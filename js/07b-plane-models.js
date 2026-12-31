/* Mission Visualizer, 3D aircraft models (WP-3D Orion + Gulfstream IV-SP)
   Part of index.html.
   This code builds the tracker's 3D airframes (lofted fuselage, airfoil wing panels, nacelles,
   props) with the NOAA livery on canvas textures. The WP-3D has a white top, a navy and gray
   belly, a navy tail with the white swoosh, and its tail registration, along with its tech
   (black nose radome, chin + belly radomes, tail Doppler boom, four turboprops); the G-IV carries
   winglets, aft fuselage nacelles, the T-tail, and its tail Doppler tube. setPlaneModel3D() picks
   the airframe from the loaded flight id (isGulfstreamFlight) and swaps it inside planeGroup3D.

   Conventions: nose at -Z, tail +Z, up +Y, span along X, all sizes in plane-local units
   (planeGroup3D applies the world scale). Fuselage textures map u around the hull (0 = belly,
   0.5 = top) and v along it (0 = nose, 1 = tail). */

    let planeModelGroup3D = null;    // airframe-only group inside planeGroup3D (the direction arrows live outside it)
    let planeModelType3D = null;     // 'p3' | 'giv'
    let planeSpinners3D = [];        // propeller groups, spun by the 3D render loop

    const NOAA_LIV = { white: '#f2f5f7', navy: '#11356f', sky: '#7ec8ec', black: '#1d2126', dark: '#2b3540', metal: '#aab4bd', prop: '#23272c', gray: '#bcc0c3', blade: '#bcc0c3', polish: '#c3c9ce' };

    // Tail registration for the fin decal: NOAA42/43 are the two WP-3Ds, NOAA49 the G-IV.
    function noaaTailReg(type) {
        if (type === 'giv') return 'N49RF';
        const s = ((typeof flightMetaData !== 'undefined' && flightMetaData) ? (flightMetaData.aircraft + ' ' + flightMetaData.id) : '');
        return (/noaa43/i.test(s) || /\d{8}I\d/i.test(s)) ? 'N43RF' : 'N42RF';
    }

    // Geometry helpers

    // Skin a list of same-length 3D point loops into one closed surface with end caps.
    // uv: u = section fraction (spanwise), v = loop fraction, or the chord fraction folded onto
    // both surfaces when foldV is set (used by textured fins so a decal reads on either side).
    function loftGeometry(sections, opts) {
        opts = opts || {};
        const P = sections[0].length, S = sections.length, row = P + 1;
        const pos = [], uvs = [], idx = [];
        for (let s = 0; s < S; s++) {
            for (let p = 0; p <= P; p++) {
                const v = sections[s][p % P];
                pos.push(v.x, v.y, v.z);
                let vv = p / P;
                if (opts.foldV) vv = vv <= 0.5 ? vv * 2 : 2 - vv * 2;
                uvs.push(opts.us ? opts.us[s] : s / (S - 1), vv);
            }
        }
        for (let s = 0; s < S - 1; s++) for (let p = 0; p < P; p++) {
            const a = s * row + p, b = a + 1, c = a + row + 1, d = a + row;
            idx.push(a, b, d, b, c, d);
        }
        [0, S - 1].forEach((s, capI) => {
            const start = pos.length / 3;
            for (let p = 0; p < P; p++) { const v = sections[s][p]; pos.push(v.x, v.y, v.z); uvs.push(capI, p / P); }
            for (let p = 1; p < P - 1; p++) {
                if (capI === 0) idx.push(start, start + p + 1, start + p);
                else idx.push(start, start + p, start + p + 1);
            }
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        // each loop's first and last vertex share a position but not a normal, which would leave a
        // hard line down the leading edge; weld them
        for (let s = 0; s < S; s++) weldNormals(geo.attributes.normal, s * row, s * row + P);
        return geo;
    }

    // Average the normals of two vertices that share a position, so a texture seam shades smoothly.
    function weldNormals(nrm, a, b) {
        const n = new THREE.Vector3(nrm.getX(a) + nrm.getX(b), nrm.getY(a) + nrm.getY(b), nrm.getZ(a) + nrm.getZ(b));
        if (n.lengthSq() < 1e-8) return;
        n.normalize();
        nrm.setXYZ(a, n.x, n.y, n.z); nrm.setXYZ(b, n.x, n.y, n.z);
    }

    // Span fractions and chord scales for a lifting panel. roundTip (a span fraction) adds closing
    // sections that round the tip off instead of ending it in a flat cut; 0 keeps the plain panel.
    function panelSections(segs, roundTip) {
        const out = [];
        for (let s = 0; s <= segs; s++) out.push({ f: (1 - (roundTip || 0)) * s / segs, k: 1 });
        if (roundTip) [0.35, 0.62, 0.82, 0.94, 0.99].forEach(q => out.push({ f: 1 - roundTip + roundTip * q, k: Math.pow(1 - Math.pow(q, 2.6), 1 / 2.6) }));
        return out;
    }

    // Closed airfoil outline: [chordwise 0..chord, thickness +up/-down], leading edge first,
    // around the trailing edge and back along the underside. Slightly cambered (flatter bottom).
    function airfoilLoop(chord, thick) {
        const ts = [0, 0.03, 0.09, 0.18, 0.32, 0.5, 0.7, 0.88, 1];
        const pts = ts.map(t => [t * chord, chord * thick * 2.4 * Math.sqrt(t) * (1 - t)]);
        for (let i = ts.length - 2; i >= 1; i--) { const t = ts[i]; pts.push([t * chord, -chord * thick * 1.6 * Math.sqrt(t) * (1 - t)]); }
        return pts;
    }

    // Chord fraction -> loft loop fraction for airfoilLoop's fixed sampling, top or bottom face.
    // Lets textures draw lines at an exact chord position despite the non-uniform point spacing.
    function loopV(t, top) {
        const ts = [0, 0.03, 0.09, 0.18, 0.32, 0.5, 0.7, 0.88, 1];
        let i = 0; while (i < ts.length - 2 && ts[i + 1] < t) i++;
        const fi = i + (t - ts[i]) / (ts[i + 1] - ts[i]);
        return top ? fi / 16 : (16 - fi) / 16;
    }

    // Painted control-surface grooves for a lifting panel: the spanwise hinge line at hinge chord
    // fraction plus a chordwise separator at each span fraction in seps, drawn on both faces and
    // wrapped around the trailing edge. Canvas x = span fraction, y = loop fraction. base/line
    // recolor the panel (a navy surface takes a darker groove line).
    function grooveTexture(hinge, seps, base, line, edge) {
        const W = 256, H = 256;
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d');
        g.fillStyle = base || NOAA_LIV.white; g.fillRect(0, 0, W, H);
        if (edge) { g.fillStyle = NOAA_LIV.polish; g.fillRect(0, 0, W, loopV(edge, true) * H); g.fillRect(0, loopV(edge, false) * H, W, H); }
        const vt = loopV(hinge, true) * H, vb = loopV(hinge, false) * H;
        const s0 = seps[0] * W, s1 = seps[seps.length - 1] * W;
        g.strokeStyle = line || '#828d99'; g.lineWidth = 2.5;
        [vt, vb].forEach(v => { g.beginPath(); g.moveTo(s0, v); g.lineTo(s1, v); g.stroke(); });
        seps.forEach(s => { g.beginPath(); g.moveTo(s * W, vt); g.lineTo(s * W, vb); g.stroke(); });
        return makePlaneTexture(cv);
    }

    // cull draws only the outer skin, so the shaded underside cannot speckle through at the edges.
    // One horizontal lifting-surface panel (half a wing or stabilizer). root = leading edge of the
    // root section; side +1/-1 mirrors it. grooves { hinge, seps } paints flap/aileron panel lines.
    function wingPanel(o) {
        const tanS = Math.tan((o.sweepDeg || 0) * Math.PI / 180), tanD = Math.tan((o.dihedralDeg || 0) * Math.PI / 180);
        const cuts = panelSections(o.segs || 3, o.roundTip), us = cuts.map(c => c.f);
        const sections = cuts.map(({ f, k }) => {
            const dist = o.halfSpan * f, full = o.rootChord + (o.tipChord - o.rootChord) * f, inset = full * (1 - k) * 0.45;
            return airfoilLoop(full * k, o.thick || 0.10).map(([cw, th]) => new THREE.Vector3(
                o.root.x + o.side * dist,
                o.root.y + tanD * dist + th,
                o.root.z + tanS * dist + inset + cw
            ));
        });
        const mat = o.grooves
            ? new THREE.MeshPhongMaterial({ map: grooveTexture(o.grooves.hinge, o.grooves.seps, o.grooves.base, o.grooves.line, o.grooves.edge), shininess: 45, side: o.cull ? (o.side > 0 ? THREE.FrontSide : THREE.BackSide) : THREE.DoubleSide })
            : o.mat;
        return new THREE.Mesh(loftGeometry(sections, { us }), mat);
    }

    // Vertical surface (fin/winglet) built at the origin, leading edge of the base at (0,0,0),
    // span along +Y; the caller positions and cants the mesh.
    function finPanel(o) {
        const tanS = Math.tan((o.sweepDeg || 0) * Math.PI / 180);
        const cuts = panelSections(o.segs || 3, o.roundTip), us = cuts.map(c => c.f);
        const sections = cuts.map(({ f, k }) => {
            const h = o.height * f, full = o.rootChord + (o.tipChord - o.rootChord) * f, inset = full * (1 - k) * (o.tipIn != null ? o.tipIn : 0.55);
            return airfoilLoop(full * k, o.thick || 0.09).map(([cw, th]) => new THREE.Vector3(th, h, tanS * h + inset + cw));
        });
        return new THREE.Mesh(loftGeometry(sections, { foldV: !!o.foldV, us }), o.mat);
    }

    // Radius and centerline offset at z along a station list, as a monotone cubic: it passes through
    // every station and never bulges past one, so a coarse list reads as one continuous curve.
    function stationAt(st, z) {
        const n = st.length;
        if (z <= st[0].z) return { z, r: st[0].r, y: st[0].y || 0 };
        if (z >= st[n - 1].z) return { z, r: st[n - 1].r, y: st[n - 1].y || 0 };
        let i = 0; while (i < n - 2 && st[i + 1].z < z) i++;
        const h = st[i + 1].z - st[i].z, t = (z - st[i].z) / h;
        const eva = key => {
            const v = k => st[k][key] || 0, d = k => (v(k + 1) - v(k)) / (st[k + 1].z - st[k].z);
            const m = k => {
                if (k === 0) return d(0);
                if (k === n - 1) return d(n - 2);
                const a = d(k - 1), b = d(k);
                return a * b <= 0 ? 0 : 2 * a * b / (a + b);
            };
            const t2 = t * t, t3 = t2 * t;
            return (2 * t3 - 3 * t2 + 1) * v(i) + (t3 - 2 * t2 + t) * h * m(i) + (3 * t2 - 2 * t3) * v(i + 1) + (t3 - t2) * h * m(i + 1);
        };
        return { z, r: eva('r'), y: eva('y') };
    }

    // The same curve through [z, value] pairs, for paint edges measured off photos.
    function curveAt(pts, z) { return stationAt(pts.map(p => ({ z: p[0], r: p[1] })), z).r; }

    // A station list resampled along that curve: `per` steps inside every original interval.
    function smoothStations(st, per) {
        const out = [];
        for (let i = 0; i < st.length - 1; i++) for (let k = 0; k < per; k++) out.push(stationAt(st, st[i].z + (st[i + 1].z - st[i].z) * k / per));
        out.push(stationAt(st, st[st.length - 1].z));
        return out;
    }

    // Body of revolution along Z from stations [{ z, r, y }], y = centerline offset (nose droop /
    // tail upsweep). uv.y is remapped to the z fraction so textures paint in station space.
    function bodyLathe(stations, mat, radial, phiStart, phiLength) {
        const pts = stations.map(s => new THREE.Vector2(Math.max(0.008, s.r), s.z));
        const geo = new THREE.LatheGeometry(pts, radial || 24, phiStart || 0, phiLength || Math.PI * 2);
        geo.rotateX(Math.PI / 2);
        const pos = geo.attributes.position, uv = geo.attributes.uv;
        const z0 = stations[0].z, z1 = stations[stations.length - 1].z;
        for (let i = 0; i < pos.count; i++) {
            const j = Math.round(uv.getY(i) * (stations.length - 1));
            pos.setY(i, pos.getY(i) + (stations[j].y || 0));
            uv.setY(i, (pos.getZ(i) - z0) / (z1 - z0));
        }
        geo.computeVertexNormals();
        // a full revolution meets itself along the belly: weld that seam so no line shows there
        if (!phiLength) {
            const rows = stations.length, last = (radial || 24) * rows;
            for (let j = 0; j < rows; j++) weldNormals(geo.attributes.normal, j, last + j);
        }
        return new THREE.Mesh(geo, mat);
    }

    // Blade paint (u runs hub to tip): black shank, light gray blade, red/white/blue tip bands.
    function propBladeTexture() {
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 8;
        const g = cv.getContext('2d');
        g.fillStyle = NOAA_LIV.blade; g.fillRect(0, 0, 256, 8);
        g.fillStyle = NOAA_LIV.black; g.fillRect(0, 0, 84, 8);
        ['#c23a34', '#f2f5f7', '#1b3f86'].forEach((c, i) => { g.fillStyle = c; g.fillRect(256 - (i + 1) * 11, 0, 11, 8); });
        return makePlaneTexture(cv);
    }

    // Four-blade propeller facing -Z: black hub, twisted paddle blades (a narrow black shank, then
    // a broad, even-width blade with a squared tip), and a faint spin disc.
    // The render loop spins everything in planeSpinners3D about Z.
    function buildProp(o, mats) {
        const grp = new THREE.Group();
        const L = o.spinnerLen, R = o.spinnerR;
        grp.add(bodyLathe(smoothStations([
            { z: -L, r: 0.008 }, { z: -L * 0.92, r: R * 0.36 }, { z: -L * 0.70, r: R * 0.70 }, { z: -L * 0.35, r: R * 0.94 }, { z: 0, r: R }
        ], 3), o.spinnerMat || mats.metal, 24));
        const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0095, 12, 10), o.spinnerMat || mats.metal);
        tip.position.z = -L + 0.004; grp.add(tip);
        const plan = [[0, 0.50], [0.18, 0.56], [0.30, 0.72], [0.42, 0.94], [0.60, 1], [0.85, 1], [0.95, 0.97], [0.99, 0.86], [1, 0.70]];
        const loops = plan.map(([f, w]) => {
            const chord = o.bladeW * w, tw = 1.05 - 0.70 * f, c = Math.cos(tw), s = Math.sin(tw);
            return airfoilLoop(chord, f < 0.2 ? 0.16 : 0.09).map(([cw, th]) => {
                const x = cw - chord * 0.45;
                return new THREE.Vector3(x * c + th * s, R * 0.55 + o.bladeLen * f, x * s - th * c);
            });
        });
        const bladeGeo = loftGeometry(loops, { us: plan.map(p => p[0]) });
        for (let i = 0; i < 4; i++) {
            const blade = new THREE.Mesh(bladeGeo, mats.blade);
            blade.position.z = -L * 0.30;
            const holder = new THREE.Group(); holder.add(blade); holder.rotation.z = i * Math.PI / 2 + 0.3;
            grp.add(holder);
        }
        const disc = new THREE.Mesh(
            new THREE.CircleGeometry(R * 0.55 + o.bladeLen + 0.004, 56),
            new THREE.MeshBasicMaterial({ color: 0x30343a, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
        disc.position.z = -L * 0.30;
        grp.add(disc);
        return grp;
    }

    // Livery textures (canvas painted, so the whole app stays asset-free)

    function makePlaneTexture(cv) {
        const tex = new THREE.CanvasTexture(cv);
        tex.flipY = false;   // canvas row 0 = v 0, so texture v tracks the painted station fraction directly
        if (typeof renderer3D !== 'undefined' && renderer3D && renderer3D.capabilities) tex.anisotropy = renderer3D.capabilities.getMaxAnisotropy();
        return tex;
    }

    // Fill between two height curves (u against station) on both sides of the hull.
    function paintBand(g, vOf, z0, z1, hi, lo, color) {
        const W = 512, H = 1024, N = 180;
        [u => u, u => 1 - u].forEach(m => {
            g.fillStyle = color; g.beginPath();
            for (let i = 0; i <= N; i++) { const z = z0 + (z1 - z0) * i / N; g[i ? 'lineTo' : 'moveTo'](W * m(hi(z)), vOf(z) * H); }
            for (let i = N; i >= 0; i--) { const z = z0 + (z1 - z0) * i / N; g.lineTo(W * m(lo(z)), vOf(z) * H); }
            g.closePath(); g.fill();
        });
    }

    // Registration or title text on both hull sides at height band u (right side; left mirrors to
    // 1-u), each side through its own reflection so the letters run nose-to-tail and stay upright.
    function paintHullTextPair(g, W, H, u, y, text, color, px, hs) {
        hs = hs || 1;   // letter-height stretch around the hull, so narrow tail sections don't squeeze the glyphs
        g.fillStyle = color; g.font = 'bold ' + px + 'px sans-serif'; g.textBaseline = 'middle';
        [[u, -1, 1, 'right'], [1 - u, 1, -1, 'left']].forEach(([uu, sx, sy, align]) => {
            g.save(); g.translate(W * uu, y);
            g.rotate(Math.PI / 2); g.scale(sx, sy * hs); g.textAlign = align;
            g.fillText(text, 0, 0); g.restore();
        });
    }

    // Fuselage hull texture. spec: { len, z0, antiGlareZ (aft end of the black nose-crown wedge,
    // or null), paintLivery(g, vOf) (plane-specific bands/sweeps, painted over the white base),
    // windows [{ z, drop }] + windowStyle 'oval'|'circle' (drop lowers a window, the overwing
    // emergency exit), tailWrap { zTop, slope } (navy tail paint sweeping down over the aft
    // fuselage), reg { text, z, u, color } (registration on both hull sides),
    // emblem { z, side, r } (NOAA emblem roundel on the one side the livery carries it) }
    function fuselageTexture(spec) {
        // painted at twice the working coordinates, so stripes, text and the emblem stay crisp up close
        const W = 512, H = 1024, SS = 2;
        const cv = document.createElement('canvas'); cv.width = W * SS; cv.height = H * SS;
        const g = cv.getContext('2d');
        g.scale(SS, SS);
        const vOf = z => (z - spec.z0) / spec.len;
        g.fillStyle = NOAA_LIV.white; g.fillRect(0, 0, W, H);
        if (spec.paintLivery) spec.paintLivery(g, vOf);
        // navy tail paint flowing off the fin down over the aft fuselage: highest at the crown,
        // sloping aft as it wraps down the sides toward the belly
        if (spec.tailWrap) {
            const wrapZ = u => spec.tailWrap.zTop + Math.pow(Math.abs(u - 0.5) * 2, 1.5) * spec.tailWrap.slope * 0.5;
            g.fillStyle = NOAA_LIV.navy;
            g.beginPath(); g.moveTo(0, H);
            for (let i = 0; i <= 64; i++) { const u = i / 64; g.lineTo(W * u, vOf(wrapZ(u)) * H); }
            g.lineTo(W, H); g.closePath(); g.fill();
            g.strokeStyle = NOAA_LIV.sky; g.lineWidth = 4;
            // the stripe crosses the crown only: it ends on the side pinstripes (stripeU) instead of
            // carrying on over the navy flank band and the belly
            const su = spec.tailWrap.stripeU || 0;
            g.beginPath();
            for (let i = 0; i <= 64; i++) { const u = su + (1 - 2 * su) * i / 64; g[i ? 'lineTo' : 'moveTo'](W * u, vOf(wrapZ(u) - 0.05) * H); }
            g.stroke();
        }
        // black anti-glare panel: only the middle of the nose crown, flowing out of the radome
        // and tapering aft toward the windshield base; the nose cheeks stay white. The visor
        // glass overlay is the windshield itself, nothing else is painted up there.
        if (spec.antiGlareZ != null) {
            g.fillStyle = NOAA_LIV.black;
            g.beginPath();
            g.moveTo(W * 0.38, 0); g.lineTo(W * 0.62, 0);
            g.lineTo(W * 0.555, vOf(spec.antiGlareZ) * H); g.lineTo(W * 0.445, vOf(spec.antiGlareZ) * H);
            g.closePath(); g.fill();
        }
        // cabin windows on both sides, just above the side line; a drop entry is lower on the
        // hull (toward the belly seam at u 0/1), the overwing emergency exit
        g.fillStyle = NOAA_LIV.black;
        (spec.windows || []).forEach(w => {
            const y = vOf(w.z) * H, du = w.drop ? 0.018 : 0;
            // u 0.285 is the starboard (right) side, 0.715 the port (left); w.side paints one side only
            // (e.g. the WP-3D's middle station is a regular window on the right, a bubble on the left).
            let us = [0.285 - du, 0.715 + du];
            if (w.side === 'right') us = [0.285 - du];
            else if (w.side === 'left') us = [0.715 + du];
            us.forEach(u => {
                if (spec.windowStyle === 'framed') {
                    // upright ovals: the hull texture is denser around the hull than along it, so the
                    // radii are given in model units (w.rz along, w.rc around) and converted here
                    const kc = W / (2 * Math.PI * (w.hullR || 0.25)), kz = H / spec.len, uu = u > 0.5 ? 1 - w.u : w.u;
                    [[0.007, NOAA_LIV.metal], [0, '#10151b']].forEach(([m, c]) => {
                        g.fillStyle = c; g.beginPath();
                        g.ellipse(W * uu, y, (w.rc + m) * kc, (w.rz + m) * kz, 0, 0, Math.PI * 2); g.fill();
                    });
                    return;
                }
                g.beginPath();
                if (spec.windowStyle === 'circle') g.arc(W * u, y, spec.windowR || 4.5, 0, Math.PI * 2);
                else g.ellipse(W * u, y, 4.5, 7, 0, 0, Math.PI * 2);
                g.fill();
            });
        });
        // No fuselage titles (the real livery carries none): just the registration and the
        // emblem roundel wherever this airframe's livery puts them.
        if (spec.reg) paintHullTextPair(g, W, H, spec.reg.u, vOf(spec.reg.z) * H, spec.reg.text, spec.reg.color, spec.reg.px || 18, spec.reg.hs || 1.8);
        const tex = makePlaneTexture(cv);
        // The roundel is the official NOAA emblem (the noaa.gov digital logo, inlined below as
        // NOAA_EMBLEM_URI), on the single side the real livery carries it, drawn through that
        // side's orientation transform so it is upright; the texture refreshes when it decodes.
        if (spec.emblem) {
            noaaEmblemImage().then(logo => {
                if (!logo) return;
                const r = spec.emblem.r || 22;
                // height on the hull as the right-side u (the left side mirrors it); defaults to
                // a touch crown-ward of the window line, just above the cheatline
                const u0 = spec.emblem.u != null ? spec.emblem.u : 0.300;
                const sides = spec.emblem.side === 'both' ? ['left', 'right'] : [spec.emblem.side];
                sides.forEach(side => {
                const xf = side === 'left' ? [1 - u0, 1, -1] : [u0, -1, 1];
                g.save(); g.translate(W * xf[0], vOf(spec.emblem.z) * H);
                g.rotate(Math.PI / 2); g.scale(xf[1], xf[2]);
                // aspect = lengthwise scale: the texture is stretched along the hull, so a round
                // roundel is drawn shorter in that direction
                const rl = r * (spec.emblem.aspect || 1);
                g.imageSmoothingQuality = 'high';
                g.drawImage(logo, -rl, -r, rl * 2, r * 2); g.restore();
                });
                tex.needsUpdate = true;
            });
        }
        return tex;
    }

    // The official NOAA emblem (a 160px copy of assets/noaa-emblem.png) inlined as a data URI:
    // data URIs load on file:// too, where fetch() is blocked, and never taint the canvas, so
    // the hull roundel appears no matter how the page is opened.
    const NOAA_EMBLEM_URI = 'data:image/png;base64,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';
    let noaaEmblemPromise = null;
    function noaaEmblemImage() {
        if (!noaaEmblemPromise) noaaEmblemPromise = new Promise(resolve => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = NOAA_EMBLEM_URI;
        });
        return noaaEmblemPromise;
    }

    // Fin decal texture: navy field, leading-edge sky stripe, the rudder hinge line, and the
    // white NOAA bird (the exact assets/noaa-bird.svg silhouette, drawn as a path). Canvas x =
    // height fraction (root to tip), y = the loft's loop fraction: the +X face maps to y [0, H/2]
    // (LE to TE) and the -X face to y [H, H/2], so each face is painted separately, with a
    // y-shear leaning the decal forward against the fin's sweep. bird overrides the decal span
    // ({ x0, xs } height base/extent, { c0, cs } chordwise): canvas space is height x chord
    // normalized, so a short-chord fin like the G-IV's needs a smaller height extent to keep
    // the bird's proportions; the WP-3D's long-chord fin takes the full root-to-tip default.
    function finTexture(rudderT, bird) {
        bird = bird || {};
        const bx0 = bird.x0 != null ? bird.x0 : 0.05, bxs = bird.xs != null ? bird.xs : 1.04;
        const bc0 = bird.c0 != null ? bird.c0 : 0.26, bcs = bird.cs != null ? bird.cs : 0.66;
        const W = bird.trueChord ? 1024 : 512, H = W;
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d');
        g.fillStyle = NOAA_LIV.navy; g.fillRect(0, 0, W, H);
        if (!bird.trueChord) {
            g.strokeStyle = NOAA_LIV.sky; g.lineWidth = 10;
            g.beginPath(); g.moveTo(W * 0.04, 0); g.lineTo(W * 0.04, H); g.stroke();
        }
        if (bird.edge) { g.fillStyle = NOAA_LIV.polish; g.fillRect(0, 0, W, loopV(bird.edge, true) * H); g.fillRect(0, loopV(bird.edge, false) * H, W, H); }
        if (rudderT != null) {
            g.strokeStyle = '#12336b'; g.lineWidth = 4;
            [loopV(rudderT, true), loopV(rudderT, false)].forEach(v => {
                g.beginPath(); g.moveTo(0, v * H); g.lineTo(W, v * H); g.stroke();
            });
        }
        [{ cy: c => c * H * 0.5 }, { cy: c => H - c * H * 0.5 }].forEach(f => {
            // trueChord places the bird by real chord fraction (the loop's samples are unevenly
            // spaced), flattening each curve to short lines so the uneven mapping stays exact
            const tc = !!bird.trueChord, top = f.cy(1) === f.cy(0) + H * 0.5;
            const B = tc ? (x, y) => [W * (bx0 + y * bxs), loopV(Math.max(0, Math.min(1, bc0 + x * bcs)), top) * H]
                : (x, y) => [W * (bx0 + y * bxs), f.cy(bc0 + x * bcs - y * 0.22)];
            let pen = [0.033, 0.876];
            const bez = (x1, y1, x2, y2, x3, y3) => {
                if (tc) {
                    for (let i = 1; i <= 12; i++) {
                        const s = i / 12, q = 1 - s, k = [q * q * q, 3 * q * q * s, 3 * q * s * s, s * s * s];
                        const p = B(k[0] * pen[0] + k[1] * x1 + k[2] * x2 + k[3] * x3, k[0] * pen[1] + k[1] * y1 + k[2] * y2 + k[3] * y3);
                        g.lineTo(p[0], p[1]);
                    }
                } else { const a = B(x1, y1), b = B(x2, y2), c = B(x3, y3); g.bezierCurveTo(a[0], a[1], b[0], b[1], c[0], c[1]); }
                pen = [x3, y3];
            };
            const lin = (x, y) => { const p = B(x, y); g.lineTo(p[0], p[1]); pen = [x, y]; };
            // a traced outline (bird.outline, [chord fraction, height fraction]) replaces the emblem's
            // bird where the airplane wears its own drawing of it
            if (bird.outline) {
                const P = bird.outline, n = P.length, Q = i => P[(i + n) % n];
                g.fillStyle = '#ffffff'; g.beginPath();
                for (let i = 0; i < n; i++) for (let k = 0; k < 6; k++) {
                    const s = k / 6, a = Q(i - 1), b = Q(i), c = Q(i + 1), d = Q(i + 2), sharp = (bird.sharp || []).includes(i), sharpN = (bird.sharp || []).includes((i + 1) % n);
                    const v = j => {
                        const m0 = sharp ? c[j] - b[j] : (c[j] - a[j]) / 2, m1 = sharpN ? c[j] - b[j] : (d[j] - b[j]) / 2;
                        return (2 * s ** 3 - 3 * s * s + 1) * b[j] + (s ** 3 - 2 * s * s + s) * m0 + (3 * s * s - 2 * s ** 3) * c[j] + (s ** 3 - s * s) * m1;
                    };
                    g[i || k ? 'lineTo' : 'moveTo'](W * v(1), loopV(Math.max(0, Math.min(1, v(0))), top) * H);
                }
                g.closePath(); g.fill(); return;
            }
            // assets/noaa-bird.svg normalized to (x right, y up); keep the two in step
            g.fillStyle = '#ffffff';
            g.beginPath();
            const s = B(0.033, 0.876); g.moveTo(s[0], s[1]);
            bez(0.192, 0.750, 0.384, 0.476, 0.529, 0.281);
            bez(0.576, 0.250, 0.610, 0.255, 0.651, 0.286);
            bez(0.715, 0.362, 0.814, 0.583, 0.866, 0.750);
            bez(0.886, 0.805, 0.905, 0.838, 0.921, 0.867);
            bez(0.907, 0.643, 0.858, 0.417, 0.773, 0.286);
            bez(0.758, 0.267, 0.742, 0.255, 0.726, 0.248);
            bez(0.740, 0.248, 0.756, 0.229, 0.770, 0.195);
            lin(0.684, 0.162);
            bez(0.653, 0.095, 0.614, 0.062, 0.584, 0.062);
            lin(0.529, 0.007);
            lin(0.520, 0.114);
            bez(0.372, 0.162, 0.195, 0.457, 0.093, 0.733);
            bez(0.067, 0.800, 0.047, 0.848, 0.033, 0.876);
            g.closePath(); g.fill();
        });
        return makePlaneTexture(cv);
    }

    // Tiny US flag texture for the fin-tip decal quads (stripes horizontal, canton upper left).
    // Plain quads use the standard flipY texture convention, unlike the hull's station-mapped
    // textures, so this one is NOT built through makePlaneTexture.
    function usFlagTexture() {
        const cv = document.createElement('canvas'); cv.width = 66; cv.height = 40;
        const g = cv.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, 66, 40);
        g.fillStyle = '#b22234';
        for (let s = 0; s < 4; s++) g.fillRect(0, s * 2 * 40 / 7, 66, 40 / 7);
        g.fillStyle = '#3c3b6e'; g.fillRect(0, 0, 28, 20);
        const tex = new THREE.CanvasTexture(cv);
        if (typeof renderer3D !== 'undefined' && renderer3D && renderer3D.capabilities) tex.anisotropy = renderer3D.capabilities.getMaxAnisotropy();
        return tex;
    }

    // A flag on each side of the fin near its tip; screen-aligned rectangles, so the fin's sweep
    // cannot shear the stripes. pos.fin (the finPanel spec, with pos.base = where the fin stands)
    // lays the flag onto the fin's curved skin; without it the quad stays flat at pos.halfThick.
    function addFinFlags(grp, pos) {
        const mat = new THREE.MeshBasicMaterial({ map: usFlagTexture(), side: THREE.DoubleSide });
        if (pos.fin) {
            const f = pos.fin, tanS = Math.tan((f.sweepDeg || 0) * Math.PI / 180);
            const skin = (y, z, side) => {
                const h = y - pos.base.y, chord = f.rootChord + (f.tipChord - f.rootChord) * h / f.height, cw = z - pos.base.z - tanS * h;
                const loop = airfoilLoop(chord, f.thick), face = side > 0 ? loop.slice(0, 9) : [loop[0]].concat(loop.slice(9).reverse(), [loop[8]]);
                let i = 0; while (i < face.length - 2 && face[i + 1][0] < cw) i++;
                const [c0, t0] = face[i], [c1, t1] = face[i + 1];
                return t0 + (t1 - t0) * Math.max(0, Math.min(1, (cw - c0) / (c1 - c0)));
            };
            [1, -1].forEach(side => {
                const geo = new THREE.PlaneGeometry(pos.w || 0.15, pos.h || 0.09, 16, 6);
                geo.rotateY(side * Math.PI / 2);
                const p = geo.attributes.position;
                for (let i = 0; i < p.count; i++) {
                    const y = p.getY(i) + pos.y, z = p.getZ(i) + pos.z;
                    p.setXYZ(i, skin(y, z, side) + side * 0.004, y, z);
                }
                grp.add(new THREE.Mesh(geo, mat));
            });
            return;
        }
        [1, -1].forEach(side => {
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.09), mat);
            quad.rotation.y = side * Math.PI / 2;
            quad.position.set(side * pos.halfThick, pos.y, pos.z);
            grp.add(quad);
        });
    }

    function planeMats(fuselageTex, finTex) {
        return {
            hull: new THREE.MeshPhongMaterial({ map: fuselageTex, shininess: 55 }),
            fin: new THREE.MeshPhongMaterial({ map: finTex, shininess: 45, side: THREE.DoubleSide }),
            white: new THREE.MeshPhongMaterial({ color: NOAA_LIV.white, shininess: 45, side: THREE.DoubleSide }),
            navy: new THREE.MeshPhongMaterial({ color: NOAA_LIV.navy, shininess: 40, side: THREE.DoubleSide }),
            gray: new THREE.MeshPhongMaterial({ color: NOAA_LIV.gray, shininess: 40, side: THREE.DoubleSide }),
            black: new THREE.MeshPhongMaterial({ color: NOAA_LIV.black, shininess: 25 }),
            dark: new THREE.MeshPhongMaterial({ color: NOAA_LIV.dark, shininess: 20 }),
            metal: new THREE.MeshPhongMaterial({ color: NOAA_LIV.metal, shininess: 80 }),
            prop: new THREE.MeshPhongMaterial({ color: NOAA_LIV.prop, shininess: 30 }),
            blade: new THREE.MeshPhongMaterial({ map: propBladeTexture(), shininess: 35, side: THREE.DoubleSide })
        };
    }

    // Thin blade antennas along the spine, a small recognizable AOC detail.
    function addAntennas(grp, mat, spots) {
        spots.forEach(([z, y, up]) => {
            const a = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.038, 0.055), mat);
            a.position.set(0, y + (up ? 0.012 : -0.012), z);
            grp.add(a);
        });
    }

    // Cockpit glazing for the WP-3D, drawn in (degrees from the crown, station z) so every pane is
    // where the photos put it: center pane, a raked pane each side, the big side window, and the
    // small eyebrow above it. Transparent between panes, so the hull paint shows through.
    // (P3_BIRD: the fin's gull, traced off a square-on photo of the airplane.)
    const P3_BIRD = [[0.044, 0.338], [0.047, 0.397], [0.082, 0.437], [0.136, 0.449], [0.214, 0.434], [0.311, 0.385], [0.401, 0.323], [0.47, 0.279], [0.541, 0.259], [0.608, 0.262], [0.659, 0.288], [0.697, 0.335], [0.726, 0.397], [0.774, 0.459], [0.844, 0.495], [0.926, 0.484], [0.873, 0.465], [0.832, 0.422], [0.773, 0.36], [0.717, 0.307], [0.672, 0.27], [0.7, 0.248], [0.641, 0.241], [0.592, 0.217], [0.554, 0.186], [0.5, 0.172], [0.46, 0.181], [0.505, 0.197], [0.539, 0.224], [0.468, 0.236], [0.387, 0.267], [0.297, 0.313], [0.199, 0.357], [0.119, 0.37], [0.068, 0.36]];
    const P3_GLASS = { z0: -2.350, z1: -1.99, arc: 84 };
    function p3GlassTexture() {
        const W = 2048, H = 720, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d'); g.lineJoin = 'round';
        const X = a => W * (a + P3_GLASS.arc) / (2 * P3_GLASS.arc), Y = z => H * (z - P3_GLASS.z0) / (P3_GLASS.z1 - P3_GLASS.z0);
        // the aft edge of the nose's anti-glare paint is drawn here, at this texture's finer
        // resolution, so the line where it meets the windshield is clean
        const foot = [[0, -2.2445], [14, -2.2420], [28, -2.2285], [40, -2.2140], [48.5, -2.2060]];
        g.fillStyle = NOAA_LIV.black; g.beginPath(); g.moveTo(X(-41.5), Y(-2.36));
        // side edge straight up to the corner, then one smooth curve along the foot of the glass
        g.lineTo(X(-48.5), Y(-2.206));
        for (let a = -48.5; a <= 48.5; a += 0.5) g.lineTo(X(a), Y(curveAt(foot, Math.abs(a))));
        g.lineTo(X(41.5), Y(-2.36)); g.closePath(); g.fill();
        // glass only, with slightly rounded corners; the white hull between the panes is the framing
        const pane = pts => [1, -1].forEach(m => {
            g.beginPath(); pts.forEach(([a, z], i) => g[i ? 'lineTo' : 'moveTo'](X(a * m), Y(z))); g.closePath();
            g.fillStyle = g.strokeStyle = '#1a232c'; g.lineWidth = 7; g.stroke(); g.fill();
        });
        pane([[0, -2.236], [12.5, -2.234], [11, -2.180], [0, -2.180]]);
        pane([[17.5, -2.232], [44, -2.198], [32.5, -2.143], [15, -2.176]]);
        pane([[54.5, -2.180], [38.5, -2.128], [50, -2.057], [70.5, -2.063]]);
        pane([[31, -2.106], [29.5, -2.050], [42.5, -2.043]]);
        return makePlaneTexture(cv);
    }

    // The long low fairing that runs up the spine into the fin. top = [z, height] along the crown;
    // each cross-section is a narrow rounded ridge, widest where it sits on the hull. It is white up
    // to the edge curve ([z, y]), then navy, where the fin's paint sweeps forward onto it.
    function dorsalFairing(top, crownY, edge) {
        const n = 34, z0 = top[0][0], z1 = top[top.length - 1][0], prof = [[-1, 0], [-0.86, 0.22], [-0.62, 0.52], [-0.36, 0.82], [0, 1], [0.36, 0.82], [0.62, 0.52], [0.86, 0.22], [1, 0]];
        const loops = [];
        for (let i = 0; i <= n; i++) {
            const f = i / n, z = z0 + (z1 - z0) * f, h = curveAt(top, z), w = 0.012 + 0.030 * Math.min(1, f * 2.0) - 0.010 * Math.max(0, f - 0.75) / 0.25;
            loops.push(prof.map(([x, y]) => new THREE.Vector3(x * w, crownY(z) - 0.03 + (h + 0.03) * y, z)));
        }
        const geo = loftGeometry(loops), pos = geo.attributes.position, uv = geo.attributes.uv, Y0 = 0.18, Y1 = 0.64;
        for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getZ(i) - z0) / (z1 - z0), (pos.getY(i) - Y0) / (Y1 - Y0));
        const W = 1024, H = 512, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        if (!edge) return new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ color: NOAA_LIV.navy, shininess: 45, side: THREE.DoubleSide }));
        const g = cv.getContext('2d'); g.fillStyle = NOAA_LIV.white; g.fillRect(0, 0, W, H);
        g.fillStyle = NOAA_LIV.navy; g.beginPath(); g.moveTo(W, 0);
        const e = edge.map(([z, y]) => ({ z: y, r: z })), y0 = edge[0][1], y1 = edge[edge.length - 1][1];
        g.lineTo(W * (edge[0][0] - 0.02 - z0) / (z1 - z0), 0);
        for (let i = 0; i <= 40; i++) { const y = y0 + (y1 - y0) * i / 40; g.lineTo(W * (stationAt(e, y).r - z0) / (z1 - z0), H * (y - Y0) / (Y1 - Y0)); }
        g.lineTo(W, H); g.closePath(); g.fill();
        return new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ map: makePlaneTexture(cv), shininess: 45, side: THREE.DoubleSide }));
    }

    // WP-3D Orion (NOAA42/NOAA43). Proportions follow the P-3 flight manual (span 99 ft 8 in, fin top
    // 24 ft 4 in above the lower skin beneath it, 13 ft 6 in props) at about 6.6 m per model unit;
    // stations and paint edges were measured off a square-on side photo of the airplane in its
    // current livery, with other photos for the front and the far side.
    function buildP3Model(reg) {
        const grp = new THREE.Group();
        // One continuous hull from the radome tip to the tail radar. The crown runs dead straight aft
        // of the cockpit and the belly sweeps up to meet the tail, as on the real airplane.
        const hull = [
            { z: -2.522, r: 0.0115, y: -0.1094 }, { z: -2.519, r: 0.0245, y: -0.1091 }, { z: -2.514, r: 0.0369, y: -0.1083 }, { z: -2.505, r: 0.0519, y: -0.1069 },
            { z: -2.488, r: 0.0682, y: -0.1045 }, { z: -2.462, r: 0.0866, y: -0.1009 }, { z: -2.432, r: 0.1038, y: -0.0968 }, { z: -2.376, r: 0.1282, y: -0.0899 },
            { z: -2.319, r: 0.1467, y: -0.0837 }, { z: -2.25, r: 0.1625, y: -0.0785 }, { z: -2.207, r: 0.185, y: -0.0565 }, { z: -2.15, r: 0.211, y: -0.0325 }, { z: -2.094, r: 0.23, y: -0.0165 }, { z: -2.038, r: 0.242, y: -0.007 },
            { z: -1.97, r: 0.249, y: -0.001 }, { z: -1.88, r: 0.25, y: 0 }, { z: 0.88, r: 0.25, y: 0 }, { z: 1.174, r: 0.2385, y: 0.0115 },
            { z: 1.512, r: 0.1985, y: 0.0505 }, { z: 1.737, r: 0.1735, y: 0.0695 }, { z: 1.962, r: 0.147, y: 0.085 }, { z: 2.16, r: 0.123, y: 0.0935 },
            { z: 2.3, r: 0.116, y: 0.0945 }, { z: 2.52, r: 0.113, y: 0.0945 }, { z: 2.56, r: 0.109, y: 0.0942 }, { z: 2.638, r: 0.087, y: 0.0935 },
            { z: 2.695, r: 0.065, y: 0.093 }, { z: 2.751, r: 0.0405, y: 0.0925 }, { z: 2.825, r: 0.0085, y: 0.092 }
        ];
        const HZ0 = hull[0].z, HLEN = hull[hull.length - 1].z - HZ0;
        const crownY = z => { const s = stationAt(hull, z); return s.y + s.r; };

        // Livery, as u (0 belly, 0.25 mid side, 0.5 crown) against station: the light-blue stripe comes
        // to a point under the cockpit, runs level along the side and then sweeps up over the crown
        // into the fin; navy fills in below it, wraps the nose underside, and takes the whole tail.
        // The lower hull between them is the same light gray as the wings and nacelles.
        const skyTop = [[-2.161, 0.1642], [-2.094, 0.1877], [-1.981, 0.2196], [-1.868, 0.2395], [-1.756, 0.2485], [-1.502, 0.2515], [-0.319, 0.2509], [-0.066, 0.2493], [0.16, 0.2575], [0.357, 0.267], [0.475, 0.2727], [0.61, 0.2872], [0.836, 0.3176], [0.948, 0.3369], [1.061, 0.3602], [1.174, 0.3949], [1.262, 0.5]];
        const skyLow = [[-2.161, 0.1621], [-2.094, 0.1813], [-1.981, 0.2047], [-1.868, 0.2196], [-1.756, 0.2258], [-1.502, 0.2288], [-0.319, 0.2294], [-0.066, 0.2277], [0.16, 0.2334], [0.357, 0.2429], [0.475, 0.2493], [0.61, 0.2636], [0.836, 0.2984], [0.948, 0.3192], [1.061, 0.3454], [1.174, 0.3826], [1.275, 0.5]];
        const navyTop = [[-2.246, 0.0099], [-2.207, 0.0849], [-2.15, 0.13], [-2.094, 0.1614], [-1.981, 0.1913], [-1.868, 0.2067], [-1.756, 0.2123], [-1.502, 0.2154], [-0.122, 0.2153], [0.16, 0.2189], [0.357, 0.2285], [0.475, 0.2368], [0.61, 0.2492], [0.836, 0.2853], [0.948, 0.3086], [1.061, 0.3332], [1.174, 0.3687], [1.3, 0.5]];
        const navyLow = [[-1.705, 0], [-1.69, 0.06], [-1.655, 0.115], [-1.6, 0.155], [-1.5, 0.185], [-1.35, 0.203], [-1.2, 0.2125], [-0.4, 0.2125], [-0.15, 0.1872], [0.385, 0.1834], [0.948, 0.18], [1.174, 0.1641], [1.399, 0.0967], [1.505, 0]];
        const oval = { rz: 0.026, rc: 0.032 };
        const tex = fuselageTexture({
            len: HLEN, z0: HZ0, antiGlareZ: null,
            paintLivery: (g, vOf) => {
                const at = pts => z => curveAt(pts, z), low = at(navyLow);
                paintBand(g, vOf, -1.70, 1.51, z => low(z) + 0.012, () => -0.002, NOAA_LIV.gray);
                paintBand(g, vOf, -2.30, 2.84, z => at(navyTop)(z) + (z > 1.299 ? 0.02 : 0), z => low(z) - 0.002, NOAA_LIV.navy);
                paintBand(g, vOf, skyTop[0][0], 1.275, at(skyTop), at(skyLow), NOAA_LIV.sky);
                // black radome with its raked edge; over the nose the anti-glare paint carries on aft
                // and stops exactly at the foot of the windshield
                const W = 512, H = 1024, U = a => W * (0.5 + a / 360);
                g.fillStyle = NOAA_LIV.black; g.beginPath(); g.moveTo(0, 0);
                const rim = [[180, -2.246], [150, -2.258], [119, -2.280], [85, -2.314], [58, -2.331], [41, -2.336], [44.5, -2.262], [44, -2.235], [30, -2.245], [12, -2.258], [0, -2.262]];
                rim.forEach(([a, z]) => g.lineTo(U(-a), vOf(z) * H));
                rim.slice().reverse().forEach(([a, z]) => g.lineTo(U(a), vOf(z) * H));
                g.lineTo(W, 0); g.closePath(); g.fill();
                // red line in the plane of the inboard props, and the outline of the port cabin door
                g.strokeStyle = '#c23a34'; g.lineWidth = 1.6;
                [0.055, 0.945].forEach((u, i) => { g.beginPath(); g.moveTo(W * u, vOf(-1.280) * H); g.lineTo(W * (u + (i ? -0.135 : 0.135)), vOf(-1.280) * H); g.stroke(); });
                g.strokeStyle = 'rgba(58,68,80,0.75)'; g.lineWidth = 1.1;   // just ahead of the aft bubble window
                g.strokeRect(W * 0.626, vOf(0.366) * H, W * 0.196, (vOf(0.466) - vOf(0.366)) * H);
            },
            // framed cabin windows: a small round one behind the cockpit on both sides, the overwing exit
            // set lower, and one more on starboard where the port side has the cabin door
            windowStyle: 'framed',
            windows: [
                { z: -2.004, rz: 0.018, rc: 0.018, u: 0.321 }, { z: -0.426, ...oval, u: 0.291 }, { z: -0.116, ...oval, u: 0.247 }, { z: 0.047, ...oval, u: 0.270 }, { z: 0.415, ...oval, u: 0.270, side: 'right' }
            ],
            reg: { text: reg, z: 1.225, u: 0.250, color: '#ffffff', px: 13.5, hs: 1.9 },
            emblem: { z: -1.405, side: 'both', r: 27, u: 0.330, aspect: 0.59 }
        });
        const mats = planeMats(tex, finTexture(0.70, { trueChord: true, outline: P3_BIRD, sharp: [0, 15, 20, 21, 25, 28] }));
        grp.add(bodyLathe(smoothStations(hull, 6), mats.hull, 72));
        const radomeMat = new THREE.MeshPhongMaterial({ color: NOAA_LIV.black, shininess: 85 });
        // small caps closing the hull's two open ends
        [[-2.5216, -0.1094, new THREE.MeshPhongMaterial({ color: NOAA_LIV.black, shininess: 5, specular: 0x000000 })], [2.824, 0.092, mats.navy]].forEach(([z, y, m]) => {
            const cap = new THREE.Mesh(new THREE.SphereGeometry(z < 0 ? 0.0122 : 0.0088, 20, 14), m);
            cap.position.set(0, y, z); if (z < 0) cap.scale.z = 0.08; grp.add(cap);
        });

        // cockpit glass, a skin's thickness proud of the hull and riding its own curve
        const glassZ = []; for (let i = 0; i <= 24; i++) glassZ.push(P3_GLASS.z0 + (P3_GLASS.z1 - P3_GLASS.z0) * i / 24);
        const glassArc = P3_GLASS.arc * Math.PI / 180;
        const glass = bodyLathe(glassZ.map(z => { const s = stationAt(hull, z); return { z, r: s.r + 0.004 * Math.min(1, (z - P3_GLASS.z0) / 0.06), y: s.y }; }),
            new THREE.MeshPhongMaterial({ map: p3GlassTexture(), shininess: 90, transparent: true, depthWrite: false }), 64, Math.PI - glassArc, glassArc * 2);
        glass.renderOrder = 1; grp.add(glass);

        // gust probe: a white tapered root on the starboard side below the cockpit window, running
        // forward past the radome, its outer half candy-striped
        const probe = new THREE.Group(); probe.position.set(0.172, -0.035, -2.10);
        const rootLen = 0.40, stripes = 18, segLen = 0.50 / stripes;
        const probeRoot = new THREE.Mesh(new THREE.CylinderGeometry(0.0125, 0.026, rootLen, 16), mats.white);
        probeRoot.rotation.x = -Math.PI / 2; probeRoot.position.z = -rootLen / 2; probe.add(probeRoot);
        const probeRed = new THREE.MeshPhongMaterial({ color: 0xc23a34, shininess: 40 });
        for (let i = 0; i < stripes; i++) {
            const r = f => 0.0125 - 0.0055 * f;
            const seg = new THREE.Mesh(new THREE.CylinderGeometry(r((i + 1) / stripes), r(i / stripes), segLen, 12), i % 2 ? mats.white : probeRed);
            seg.rotation.x = -Math.PI / 2; seg.position.z = -rootLen - (i + 0.5) * segLen; probe.add(seg);
        }
        if (reg !== 'N43RF') grp.add(probe);

        // wings: 18 ft 11 in root chord tapering to 7 ft 7 in, near-straight, 6 degrees of dihedral
        const DIH = 6, wingRootY = -0.165;
        const wing = { rootChord: 0.875, tipChord: 0.35, halfSpan: 2.30, roundTip: 0.03, cull: true, sweepDeg: 3.3, dihedralDeg: DIH, thick: 0.095, mat: mats.gray, root: { x: 0, y: wingRootY, z: -0.82 }, grooves: { hinge: 0.76, seps: [0.13, 0.62, 0.965], base: NOAA_LIV.gray, line: '#737b81' } };
        grp.add(wingPanel({ ...wing, side: 1 }));
        grp.add(wingPanel({ ...wing, side: -1 }));

        // tailplane: broad, with the P-3's marked upward tilt
        const htail = { rootChord: 0.57, tipChord: 0.24, halfSpan: 0.97, roundTip: 0.05, cull: true, sweepDeg: 13.5, dihedralDeg: 8.5, thick: 0.08, mat: mats.navy, root: { x: 0, y: 0.130, z: 1.575 }, grooves: { hinge: 0.66, seps: [0.13, 0.95], base: NOAA_LIV.navy, line: '#0b2450' } };
        grp.add(wingPanel({ ...htail, side: 1 }));
        grp.add(wingPanel({ ...htail, side: -1 }));

        // fin: upright and fairly narrow, trailing edge leaning slightly forward, the NOAA bird spread
        // across its lower half and the flag above it
        const finSpec = { height: 0.907, rootChord: 0.825, tipChord: 0.221, sweepDeg: 22.64, thick: 0.075, segs: 8, roundTip: 0.13, tipIn: 0.22, mat: mats.fin };
        const finBase = { y: 0.14, z: 1.368 };
        const fin = finPanel(finSpec);
        fin.position.set(0, finBase.y, finBase.z); grp.add(fin);
        addFinFlags(grp, { fin: finSpec, base: finBase, y: 0.669, z: 1.727, w: 0.196, h: 0.090 });

        // dorsal fairing: white, starting well forward on the spine and curving up into the fin's
        // leading edge about a third of the way up it
        grp.add(dorsalFairing([[0.554, 0], [0.639, 0.0101], [0.723, 0.0248], [0.836, 0.0445], [0.948, 0.0642], [1.061, 0.0879], [1.174, 0.1149], [1.286, 0.1544], [1.399, 0.2107], [1.455, 0.2501], [1.512, 0.2952], [1.557, 0.3459], [1.585, 0.330], [1.63, 0.240]], crownY, [[1.303, 0.25], [1.343, 0.286], [1.399, 0.348], [1.455, 0.416], [1.512, 0.517], [1.546, 0.585], [1.568, 0.63]]));
        // stub antenna on the fin tip
        const finTip = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.010, 0.030, 12), mats.navy);
        finTip.position.set(0, 1.056, 1.795); grp.add(finTip);

        // (the tail Doppler radome is the end of the hull itself: a cylinder closing to a point)

        // lower fuselage radar: the long flat black dome under the forward belly, on a gray fairing
        const pedestal = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 22), mats.gray);
        pedestal.scale.set(0.215, 0.115, 0.35); pedestal.position.set(0, -0.225, -1.33); grp.add(pedestal);
        const belly = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 28), radomeMat);
        belly.scale.set(0.235, 0.092, 0.315); belly.position.set(0, -0.338, -1.365); grp.add(belly);

        // four turboprops at 31% and 60% of the half span. The deep oval nacelles straddle the wing and
        // run on over it to the exhaust at the trailing edge; the black intake is above the hub.
        [[0.725, -1.280], [1.385, -1.245]].forEach(([xs, pz]) => {
            [1, -1].forEach(side => {
                const x = xs * side, y0 = wingRootY + Math.tan(DIH * Math.PI / 180) * xs + 0.028, end = 0.010 - 0.070 * (xs > 1 ? 1 : 0);
                const nac = bodyLathe(smoothStations([
                    { z: pz + 0.012, r: 0.076 }, { z: pz + 0.03, r: 0.088 }, { z: pz + 0.10, r: 0.101 }, { z: -0.92, r: 0.110 }, { z: -0.66, r: 0.108, y: 0.004 },
                    { z: -0.38, r: 0.088, y: 0.018 }, { z: -0.16, r: 0.058, y: 0.030 }, { z: end, r: 0.040, y: 0.034 }
                ], 5), mats.gray, 36);
                nac.scale.set(0.90, 1.10, 1); nac.position.set(x, y0, 0); grp.add(nac);
                const outlet = new THREE.Mesh(new THREE.CircleGeometry(0.0385, 28), mats.dark);
                outlet.scale.set(0.90, 1.10, 1); outlet.position.set(x, y0 + 0.034 * 1.10, end + 0.0006); grp.add(outlet);
                const face = new THREE.Mesh(new THREE.CircleGeometry(0.0755, 32), mats.black);
                face.scale.set(0.90, 1.10, 1); face.rotation.y = Math.PI; face.position.set(x, y0, pz + 0.0125); grp.add(face);
                // intake scoop: its lip stands above the cowl, black inside, fairing back into the top
                const scoop = bodyLathe(smoothStations([
                    { z: pz + 0.030, r: 0.036, y: 0.080 }, { z: pz + 0.045, r: 0.042, y: 0.080 }, { z: pz + 0.16, r: 0.044, y: 0.080 }, { z: pz + 0.34, r: 0.034, y: 0.078 }, { z: pz + 0.52, r: 0.010, y: 0.080 }
                ], 4), mats.gray, 28);
                scoop.scale.x = 1.25; scoop.position.set(x, y0, 0); grp.add(scoop);
                const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.0365, 28), mats.black);
                mouth.scale.x = 1.25; mouth.rotation.y = Math.PI; mouth.position.set(x, y0 + 0.080, pz + 0.0305); grp.add(mouth);
                const prop = buildProp({ bladeLen: 0.274, bladeW: 0.066, spinnerR: 0.050, spinnerLen: 0.10, spinnerMat: mats.black }, mats);
                prop.position.set(x, y0, pz); grp.add(prop); planeSpinners3D.push(prop);
            });
        });

        // bubble observation windows bulging from the hull: forward on both sides, aft on both sides.
        // A thin metal ring, then the dark dome.
        [[-1.632, 0.054], [0.577, 0.057]].forEach(([z, y]) => {
            [1, -1].forEach(side => {
                const s = stationAt(hull, z), ang = Math.asin((y - s.y) / s.r), X = Math.cos(ang) * s.r;
                [[0.041, 0.009, mats.metal], [0.034, 0.020, mats.black]].forEach(([r, d, m]) => {
                    const b = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), m);
                    b.scale.set(d, r, r); b.position.set(side * X, y, z); b.rotation.z = side * ang; grp.add(b);
                });
            });
        });

        // wing-to-body fairing under the hull, and the wingtip position lights (red port, green starboard)
        const keel = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), mats.gray);
        keel.scale.set(0.225, 0.085, 0.60); keel.position.set(0, -0.185, -0.39); grp.add(keel);
        [[1, 0x2fae5a], [-1, 0xd23b2f]].forEach(([side, c]) => {
            const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.010, 12, 10), new THREE.MeshBasicMaterial({ color: c }));
            lamp.scale.z = 2.2; lamp.position.set(side * 2.288, wingRootY + Math.tan(DIH * Math.PI / 180) * 2.288, -0.55); grp.add(lamp);
        });

        // red anti-collision beacon and the antennas on the spine
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 10), new THREE.MeshBasicMaterial({ color: 0xd23b2f }));
        beacon.position.set(0, 0.254, -0.15); grp.add(beacon);
        addAntennas(grp, mats.white, [[-0.62, 0.25, true], [0.40, 0.25, true]]);
        // the tall raked blade behind the cockpit, and a small round dome aft of it
        const blade = finPanel({ height: 0.075, rootChord: 0.050, tipChord: 0.026, sweepDeg: 30, thick: 0.10, roundTip: 0.15, mat: mats.white });
        blade.position.set(0, 0.246, -1.64); grp.add(blade);
        const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.021, 0.022, 20), mats.white);
        dome.position.set(0, 0.258, -1.02); grp.add(dome);
        return grp;
    }

    // Gulfstream IV-SP (NOAA49), built in meters: z back from the nose tip, y up from the cabin
    // window line, x out from the centerline. The points were solved from six photos of the airplane
    // in its current livery, scaled to the published 77 ft 10 in span, then drawn at the WP-3D's
    // 6.6 m per model unit so the two airplanes are in true proportion to each other.
    const GIV = { u: 6.6, z: m => (m - 13.2) / 6.6, y: m => (m + 0.17) / 6.6, l: m => m / 6.6 };
    // the fin's gull, traced off a side photo: [chord fraction, height fraction]
    const GIV_BIRD = [[0.973, 0.622], [0.897, 0.638], [0.835, 0.616], [0.802, 0.569], [0.797, 0.497], [0.792, 0.426], [0.768, 0.366], [0.731, 0.338], [0.681, 0.336], [0.614, 0.366], [0.528, 0.425], [0.43, 0.495], [0.326, 0.565], [0.235, 0.612], [0.146, 0.635], [0.095, 0.627], [0.073, 0.587], [0.076, 0.512], [0.109, 0.529], [0.172, 0.534], [0.242, 0.513], [0.334, 0.46], [0.426, 0.401], [0.521, 0.35], [0.605, 0.312], [0.689, 0.296], [0.668, 0.265], [0.625, 0.253], [0.682, 0.237], [0.734, 0.255], [0.765, 0.296], [0.81, 0.307], [0.875, 0.314], [0.838, 0.329], [0.791, 0.331], [0.808, 0.366], [0.843, 0.402], [0.861, 0.45], [0.868, 0.521], [0.882, 0.581], [0.926, 0.61]];

    // Oval-section body along z from stations [z, half width, top, bottom] in meters.
    function givOvalLoft(st, mat) {
        const n = 28, at = k => z => curveAt(st.map(s => [s[0], s[k]]), z), loops = [];
        for (let i = 0; i < st.length - 1; i++) for (let k = 0; k < 4 + (i === st.length - 2 ? 1 : 0); k++) {
            const z = st[i][0] + (st[i + 1][0] - st[i][0]) * k / 4, a = at(1)(z), t = at(2)(z), b = at(3)(z), loop = [];
            for (let j = 0; j < n; j++) { const q = 2 * Math.PI * j / n; loop.push(new THREE.Vector3(GIV.l(a * Math.sin(q)), GIV.y((t + b) / 2 - (t - b) / 2 * Math.cos(q)), GIV.z(z))); }
            loops.push(loop);
        }
        return new THREE.Mesh(loftGeometry(loops), mat);
    }

    // Engine cowl paint: navy over white with the sky stripe between, and the registration on the
    // outboard face of both engines.
    function givCowlTexture(reg, side, z0, z1) {
        const W = 1024, H = 1024, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d'), Yv = z => H * (z - z0) / (z1 - z0);
        g.fillStyle = NOAA_LIV.white; g.fillRect(0, 0, W, H);
        const band = (lo0, lo1, hi0, hi1, c) => [u => u, u => 1 - u].forEach(m => {
            g.fillStyle = c; g.beginPath();
            g.moveTo(W * m(lo0), 0); g.lineTo(W * m(lo1), H); g.lineTo(W * m(hi1), H); g.lineTo(W * m(hi0), 0); g.closePath(); g.fill();
        });
        band(0.226, 0.254, 0.501, 0.501, NOAA_LIV.navy);
        band(0.176, 0.192, 0.206, 0.233, NOAA_LIV.sky);
        g.fillStyle = '#ffffff'; g.font = 'bold 74px Arial, Helvetica, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
        g.save(); g.translate(W * (side > 0 ? 0.292 : 0.708), Yv(16.40)); g.rotate(Math.PI / 2);
        g.scale((side > 0 ? -1 : 1) * 400 / g.measureText(reg).width, side > 0 ? 1 : -1);
        g.fillText(reg, 0, 0); g.restore();
        return makePlaneTexture(cv);
    }

    // The two wide windshield panes either side of the center post, and the side window behind
    // each, drawn in (degrees from the crown, station) on a transparent sheet over the hull.
    const GIV_GLASS = { z0: 1.80, z1: 3.60, arc: 80 };
    function givGlassTexture() {
        const W = 2048, H = 900, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d'); g.lineJoin = 'round';
        const X = a => W * (a + GIV_GLASS.arc) / (2 * GIV_GLASS.arc), Y = z => H * (z - GIV_GLASS.z0) / (GIV_GLASS.z1 - GIV_GLASS.z0);
        const sheet = g.createLinearGradient(0, Y(1.95), 0, Y(3.4));
        sheet.addColorStop(0, '#2a3743'); sheet.addColorStop(1, '#141b22');
        const pane = (pts, frame) => [1, -1].forEach(m => {
            const path = () => { g.beginPath(); pts.forEach(([a, z], i) => g[i ? 'lineTo' : 'moveTo'](X(a * m), Y(z))); g.closePath(); };
            path(); g.strokeStyle = '#8c969f'; g.lineWidth = frame; g.stroke();
            path(); g.fillStyle = g.strokeStyle = sheet; g.lineWidth = 6; g.stroke(); g.fill();
        });
        const edge = (pts, a0, a1) => { const o = []; for (let i = 0; i <= 16; i++) { const a = a0 + (a1 - a0) * i / 16; o.push([a, curveAt(pts, a)]); } return o; };
        pane(edge([[0, 1.96], [12, 1.985], [25, 2.09], [36, 2.25], [47, 2.52], [51, 2.66]], 5.2, 51)
            .concat(edge([[0, 2.67], [12, 2.71], [21, 2.79], [30, 2.92], [36, 3.03]], 36, 4.6)), 17);
        pane([[56.5, 2.75], [68.5, 3.40], [45.5, 3.41], [41.5, 3.24]], 15);
        return makePlaneTexture(cv);
    }

    function buildGIVModel(reg) {
        const grp = new THREE.Group(), { z: Z, y: Y, l: L } = GIV;
        const mesh = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(L(x), Y(y), Z(z)); grp.add(m); return m; };
        // hull: long pointed nose, straight cabin, and a belly that sweeps up into the constant-section
        // tail Doppler radar tube with its rounded end
        const hull = [[0, 0.02, -0.71], [0.02, 0.045, -0.71], [0.06, 0.080, -0.71], [0.15, 0.135, -0.705], [0.3, 0.22, -0.70], [0.5, 0.33, -0.68], [0.8, 0.45, -0.655], [1.1, 0.53, -0.63],
            [1.5, 0.618, -0.595], [2.0, 0.765, -0.53], [2.4, 0.90, -0.44], [2.7, 1.005, -0.35], [2.9, 1.06, -0.295], [3.2, 1.13, -0.22], [3.5, 1.172, -0.18], [3.8, 1.187, -0.17], [4.2, 1.19, -0.17],
            [16.5, 1.19, -0.17], [17.3, 1.186, -0.172], [18.0, 1.155, -0.175], [19.0, 1.055, -0.165], [20.0, 0.905, -0.150], [21.0, 0.755, -0.165], [22.0, 0.655, -0.225], [23.0, 0.605, -0.268], [24.0, 0.57, -0.285],
            [24.6, 0.56, -0.285], [25.0, 0.505, -0.28], [25.4, 0.415, -0.27], [25.7, 0.32, -0.265], [25.9, 0.225, -0.26], [26.03, 0.13, -0.26], [26.10, 0.055, -0.26], [26.12, 0.02, -0.26]
        ].map(([z, r, y]) => ({ z: Z(z), r: L(r), y: Y(y) }));
        const HZ0 = hull[0].z, HLEN = hull[hull.length - 1].z - HZ0;
        const crownY = z => { const s = stationAt(hull, z); return s.y + s.r; };

        // Livery, as u (0 belly, 0.25 mid side, 0.5 crown) against meters, the same on both sides: navy
        // starts under the cockpit, covers the forward belly, climbs across the windows and closes over
        // the crown between the engines; the sky stripe follows underneath it to the tail.
        const navyTop = [[3.6, 0], [3.78, 0.016], [4.3, 0.046], [4.84, 0.074], [5.5, 0.096], [6.0, 0.114], [6.64, 0.135], [7.4, 0.170], [8.15, 0.206], [8.9, 0.236], [9.73, 0.269], [10.4, 0.297], [11.13, 0.322], [12, 0.350], [13, 0.383], [14, 0.416], [15, 0.452], [16, 0.486], [16.5, 0.502]];
        const navyLow = [[8.0, 0], [8.06, 0.044], [8.14, 0.088], [8.24, 0.118], [8.5, 0.155], [9.0, 0.194], [9.7, 0.228], [10.5, 0.253], [11.3, 0.273], [12.1, 0.290], [13, 0.306], [14.6, 0.331], [17, 0.360], [20, 0.402], [21, 0.424], [22.5, 0.462], [24.05, 0.497]];
        const skyTop = [[8.5, 0.140], [9.15, 0.190], [9.7, 0.211], [10.5, 0.236], [11, 0.252], [11.7, 0.268], [13, 0.288], [14.6, 0.311], [17, 0.336], [20, 0.370], [20.9, 0.388], [21.7, 0.407], [22.4, 0.430]];
        const skyLow = [[8.5, 0.139], [9.15, 0.183], [9.7, 0.202], [10.5, 0.221], [11, 0.233], [11.7, 0.2475], [13, 0.267], [14.6, 0.288], [17, 0.308], [20, 0.334], [20.9, 0.354], [21.8, 0.391], [22.4, 0.429]];
        const tex = fuselageTexture({
            len: HLEN, z0: HZ0, antiGlareZ: null,
            paintLivery: (g, vOf) => {
                const W = 512, H = 1024, V = m => vOf(Z(m)) * H, kc = m => W * m / (2 * Math.PI * 1.19), kz = m => m / 6.6 / HLEN * H;
                const at = pts => z => curveAt(pts, z * GIV.u + 13.2);
                paintBand(g, vOf, Z(3.6), Z(24.05), z => z > Z(16.4) ? 0.502 : at(navyTop)(z), z => z < Z(8.0) ? -0.002 : at(navyLow)(z), NOAA_LIV.navy);
                paintBand(g, vOf, Z(8.5), Z(22.4), at(skyTop), at(skyLow), NOAA_LIV.sky);
                const ring = (m, c, lw) => { g.strokeStyle = c; g.lineWidth = lw; g.beginPath(); g.moveTo(0, V(m)); g.lineTo(W, V(m)); g.stroke(); };
                ring(1.42, 'rgba(110,120,130,0.40)', 0.7); ring(25.0, 'rgba(110,120,130,0.45)', 0.8); ring(23.3, 'rgba(110,120,130,0.30)', 0.8);
                const oval = (u, m, rz, rc, c) => { g.fillStyle = c; g.beginPath(); g.ellipse(W * u, V(m), kc(rc), kz(rz), 0, 0, Math.PI * 2); g.fill(); };
                // six big oval windows a side; the two aft ones are exits set in wide white frames, and the
                // forward one on starboard is blanked off around a small instrument port
                for (let i = 0; i < 6; i++) [0.2725, 0.7275].forEach(u => {
                    const m = 6.38 + 1.235 * i, blank = i === 0 && u < 0.5, exit = i > 3;
                    if (exit) oval(u, m, 0.415, 0.315, NOAA_LIV.white);
                    oval(u, m, exit ? 0.365 : 0.36, exit ? 0.265 : 0.26, '#98a2ab');
                    if (blank) { oval(u, m, 0.335, 0.235, NOAA_LIV.white); g.fillStyle = '#6f7880'; g.fillRect(W * u - kc(0.09), V(m) - kz(0.09), kc(0.18), kz(0.18)); return; }
                    oval(u, m, 0.33, 0.23, '#1c252d');
                    g.save(); g.beginPath(); g.ellipse(W * u, V(m), kc(0.23), kz(0.33), 0, 0, Math.PI * 2); g.clip();
                    const s = u < 0.5 ? 1 : -1, sheen = g.createLinearGradient(W * u + s * kc(0.23), 0, W * u - s * kc(0.15), 0);
                    sheen.addColorStop(0, 'rgba(165,188,208,0.55)'); sheen.addColorStop(1, 'rgba(165,188,208,0)');
                    g.fillStyle = sheen; g.fillRect(W * u - kc(0.23), V(m) - kz(0.33), kc(0.46), kz(0.66)); g.restore();
                });
                // cabin door outline, port side only
                g.strokeStyle = 'rgba(70,80,92,0.80)'; g.lineWidth = 1.3;
                const dx = W * 0.626, dw = W * 0.240, dy = V(3.83), dh = V(4.71) - dy, r = 5;
                g.beginPath(); g.moveTo(dx + r, dy); g.arcTo(dx + dw, dy, dx + dw, dy + dh, r); g.arcTo(dx + dw, dy + dh, dx, dy + dh, r); g.arcTo(dx, dy + dh, dx, dy, r); g.arcTo(dx, dy, dx + dw, dy, r); g.closePath(); g.stroke();
                // starboard vents, and the static ports and probes both sides
                oval(0.170, 3.88, 0.085, 0.085, '#5b646c'); oval(0.171, 4.18, 0.105, 0.085, '#5b646c'); oval(0.202, 19.98, 0.12, 0.12, '#7c858d'); oval(0.187, 18.30, 0.46, 0.13, '#23292f');
                [u => u, u => 1 - u].forEach(m => { oval(m(0.276), 1.56, 0.05, 0.05, '#3a434c'); oval(m(0.205), 1.51, 0.05, 0.04, '#3a434c'); oval(m(0.243), 3.56, 0.03, 0.03, '#6f7880'); oval(m(0.221), 5.48, 0.03, 0.03, '#6f7880'); oval(m(0.161), 5.47, 0.03, 0.03, '#6f7880'); });
            },
            emblem: { z: Z(5.32), side: 'both', r: 25, u: 0.326, aspect: 0.571 }
        });
        const mats = planeMats(tex, finTexture(0.70, { trueChord: true, edge: 0.05, outline: GIV_BIRD, sharp: [0, 17, 25, 27, 32, 34] }));
        const polish = new THREE.MeshPhongMaterial({ color: NOAA_LIV.polish, shininess: 95, side: THREE.DoubleSide });
        grp.add(bodyLathe(smoothStations(hull, 6), mats.hull, 72));
        [[0.02, -0.71, 0.45], [26.10, -0.26, 0.5]].forEach(([z, y, k]) => { mesh(new THREE.SphereGeometry(L(0.047), 20, 14), mats.white, 0, y, z).scale.z = k; });

        // cockpit glass, a skin's thickness proud of the hull and riding its own curve
        const gz = []; for (let i = 0; i <= 28; i++) gz.push(Z(GIV_GLASS.z0 + (GIV_GLASS.z1 - GIV_GLASS.z0) * i / 28));
        const arc = GIV_GLASS.arc * Math.PI / 180;
        const glass = bodyLathe(gz.map(z => { const s = stationAt(hull, z); return { z, r: s.r + 0.003, y: s.y }; }),
            new THREE.MeshPhongMaterial({ map: givGlassTexture(), shininess: 90, transparent: true, depthWrite: false }), 64, Math.PI - arc, arc * 2);
        glass.renderOrder = 1; grp.add(glass);

        // the deep fairing that carries the wing under the cabin
        grp.add(givOvalLoft([[8.0, 0.06, -1.20, -1.30], [8.3, 0.42, -1.00, -1.41], [8.7, 0.72, -0.80, -1.47], [9.2, 0.95, -0.62, -1.55], [10, 1.14, -0.50, -1.68], [11, 1.22, -0.42, -1.79], [12, 1.24, -0.40, -1.82],
            [13, 1.24, -0.40, -1.78], [14, 1.22, -0.42, -1.69], [15, 1.15, -0.50, -1.59], [16, 1.02, -0.62, -1.50], [17, 0.80, -0.80, -1.42], [18, 0.50, -1.00, -1.33], [18.8, 0.10, -1.10, -1.18]], mats.white));

        // swept wings with polished leading edges, and tall raked winglets standing on the aft part of the tip
        const wing = { rootChord: L(5.94), tipChord: L(1.85), halfSpan: L(11.45), roundTip: 0.012, cull: true, sweepDeg: 30.6, dihedralDeg: 2.55, thick: 0.085, segs: 20, root: { x: 0, y: Y(-1.41), z: Z(8.88) }, grooves: { hinge: 0.76, seps: [0.13, 0.60, 0.93], base: '#e6eaed', line: '#8b959e', edge: 0.03 } };
        const tail = { rootChord: L(2.65), tipChord: L(1.12), halfSpan: L(4.87), roundTip: 0.03, cull: true, sweepDeg: 31.6, dihedralDeg: 1.2, thick: 0.075, segs: 12, root: { x: 0, y: Y(3.85), z: Z(22.95) }, grooves: { hinge: 0.66, seps: [0.10, 0.95], base: NOAA_LIV.navy, line: '#0b2450', edge: 0.04 } };
        const wlTex = (() => {
            const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
            const g = cv.getContext('2d'); g.fillStyle = NOAA_LIV.white; g.fillRect(0, 0, 256, 128);
            g.fillStyle = NOAA_LIV.sky; g.fillRect(218, 0, 22, 128); g.fillStyle = '#4a545d'; g.fillRect(243, 0, 13, 128);
            g.fillStyle = NOAA_LIV.polish; g.fillRect(0, 0, 256, loopV(0.07, true) * 256);
            return new THREE.MeshPhongMaterial({ map: makePlaneTexture(cv), shininess: 45, side: THREE.DoubleSide });
        })();
        [1, -1].forEach(side => {
            grp.add(wingPanel({ ...wing, side })); grp.add(wingPanel({ ...tail, side }));
            const wl = finPanel({ height: L(1.72), rootChord: L(1.32), tipChord: L(0.33), sweepDeg: 41.5, thick: 0.055, segs: 6, foldV: true, mat: wlTex });
            wl.position.set(side * L(11.42), Y(-0.92), Z(16.30)); wl.rotation.z = side * -0.25; grp.add(wl);
            const lamp = new THREE.Mesh(new THREE.SphereGeometry(L(0.055), 12, 10), new THREE.MeshBasicMaterial({ color: side > 0 ? 0x2fae5a : 0xd23b2f }));
            lamp.scale.z = 2.4; lamp.position.set(side * L(11.15), Y(-0.905), Z(15.53)); grp.add(lamp);
        });

        // engines: polished intake lip around a real duct with the fan inside, painted cowl, bare metal
        // reverser and exhaust with the actuator housing along each side
        const nx = 2.12, cowl = [[14.70, 0.803, 0.560], [15.2, 0.845, 0.520], [15.7, 0.850, 0.500], [16.6, 0.835, 0.455], [17.3, 0.785, 0.450], [17.87, 0.720, 0.450]];
        const st = a => a.map(([z, r, y]) => ({ z: Z(z), r: L(r), y: L(y) }));
        const steel = new THREE.MeshPhongMaterial({ color: '#7d8388', shininess: 80, side: THREE.DoubleSide }), duct = new THREE.MeshPhongMaterial({ color: '#565d64', shininess: 30, side: THREE.BackSide });
        const fanTex = (() => {
            const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d');
            g.fillStyle = '#15191d'; g.fillRect(0, 0, 256, 256); g.strokeStyle = '#4a525a'; g.lineWidth = 3.2;
            for (let i = 0; i < 22; i++) { const a = i / 22 * Math.PI * 2; g.beginPath(); g.moveTo(128 + 30 * Math.cos(a), 128 + 30 * Math.sin(a)); g.lineTo(128 + 122 * Math.cos(a + 0.22), 128 + 122 * Math.sin(a + 0.22)); g.stroke(); }
            return new THREE.CanvasTexture(cv);
        })();
        [1, -1].forEach(side => {
            const nac = new THREE.Group(); nac.position.set(side * L(nx), Y(0), 0); nac.scale.x = 0.95; grp.add(nac);
            const add = (stations, mat, n) => nac.add(bodyLathe(smoothStations(st(stations), n || 5), mat, 48));
            add(cowl, new THREE.MeshPhongMaterial({ map: givCowlTexture(reg, side, 14.70, 17.87), shininess: 60 }));
            add([[14.40, 0.672, 0.580], [14.415, 0.705, 0.579], [14.46, 0.738, 0.577], [14.55, 0.772, 0.570], [14.70, 0.803, 0.560]], polish);
            add([[14.40, 0.672, 0.580], [14.42, 0.645, 0.580], [14.48, 0.625, 0.578], [14.60, 0.612, 0.572]], polish);
            add([[14.60, 0.612, 0.572], [15.25, 0.640, 0.530]], duct);
            const fan = new THREE.Mesh(new THREE.CircleGeometry(L(0.635), 40), new THREE.MeshPhongMaterial({ map: fanTex, shininess: 40 }));
            fan.rotation.y = Math.PI; fan.position.set(0, L(0.531), Z(15.22)); nac.add(fan);
            add([[14.93, 0.02, 0.531], [15.0, 0.065, 0.531], [15.22, 0.155, 0.531]], polish, 3);
            add([[17.87, 0.720, 0.450], [18.2, 0.655, 0.440], [18.55, 0.590, 0.430]], polish);
            add([[18.55, 0.585, 0.430], [19.1, 0.500, 0.425], [19.62, 0.425, 0.420]], steel);
            const out = new THREE.Mesh(new THREE.CircleGeometry(L(0.42), 32), mats.dark); out.position.set(0, L(0.42), Z(19.56)); nac.add(out);
            [1, -1].forEach(s => {
                const rod = bodyLathe(smoothStations([{ z: Z(17.80), r: L(0.06) }, { z: Z(17.95), r: L(0.145) }, { z: Z(19.2), r: L(0.145) }, { z: Z(19.62), r: L(0.10) }, { z: Z(19.68), r: L(0.02) }], 4), polish, 20);
                rod.scale.x = 0.75; rod.position.set(s * L(0.60), L(0.34), 0); rod.rotation.y = s * -0.018; nac.add(rod);
            });
            grp.add(wingPanel({ rootChord: L(3.5), tipChord: L(3.2), halfSpan: L(0.62), side, sweepDeg: 14, thick: 0.055, mat: mats.white, root: { x: side * L(0.90), y: Y(0.42), z: Z(15.15) } }));
        });

        // fin and its long dorsal fairing, the gull across the lower half and the flag above it
        const finSpec = { height: L(3.78), rootChord: L(4.42), tipChord: L(2.84), sweepDeg: 39.54, thick: 0.05, segs: 8, mat: mats.fin }, finBase = { y: Y(0.10), z: Z(19.58) };
        const fin = finPanel(finSpec); fin.position.set(0, finBase.y, finBase.z); grp.add(fin);
        addFinFlags(grp, { fin: finSpec, base: finBase, y: Y(2.99), z: Z(23.30), w: L(0.50), h: L(0.32) });
        const top = [[15.3, 1.02], [16.2, 1.08], [17.2, 1.15], [18.45, 1.255], [19.3, 1.325], [20.0, 1.385], [20.35, 1.425], [20.7, 1.590], [20.95, 1.800], [21.2, 2.040], [21.32, 1.95], [21.6, 1.5]];
        grp.add(dorsalFairing(top.map(([z, y]) => [Z(z), Y(y) - crownY(Z(z))]), crownY));
        // small air scoop on each side of the fin, on the gull's forward wing
        mesh(new THREE.BoxGeometry(L(0.34), L(0.07), L(0.46)), mats.gray, 0, 2.37, 22.18);

        // the domed fairing where the tailplane crosses the fin, ending in a spike
        grp.add(givOvalLoft([[22.62, 0.03, 3.90, 3.80], [22.96, 0.13, 3.99, 3.74], [23.36, 0.21, 4.13, 3.68], [23.76, 0.255, 4.25, 3.64], [24.25, 0.265, 4.27, 3.62], [24.66, 0.25, 4.20, 3.61], [25.17, 0.20, 3.99, 3.61], [25.5, 0.155, 3.88, 3.63], [25.9, 0.09, 3.82, 3.68], [26.19, 0.012, 3.77, 3.74]], mats.navy));

        // antennas: two raked blades on the roof, the big one under the wing's leading edge, two aft of it
        const blade = (z, y, h, c0, c1, sweep, down) => {
            const b = finPanel({ height: L(h), rootChord: L(c0), tipChord: L(c1), sweepDeg: sweep, thick: 0.10, roundTip: 0.08, mat: mats.white });
            b.position.set(0, Y(y), Z(z)); if (down) b.scale.y = -1; grp.add(b);
        };
        blade(6.58, 0.99, 0.47, 0.30, 0.15, 34); blade(5.62, 0.99, 0.32, 0.27, 0.14, 40);
        blade(8.15, -1.33, 0.49, 0.32, 0.15, 32, true); blade(15.50, -1.50, 0.32, 0.26, 0.13, 36, true); blade(16.55, -1.40, 0.32, 0.26, 0.13, 36, true);
        [[9.0, 1.03], [12.6, -1.82]].forEach(([z, y]) => mesh(new THREE.SphereGeometry(L(0.075), 14, 10), new THREE.MeshBasicMaterial({ color: 0xd23b2f }), 0, y, z));
        return grp;
    }


    function disposePlaneObject3D(root) {
        root.traverse(o => {
            if (o.geometry) o.geometry.dispose();
            if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
        });
    }

    // Build (or swap) the airframe inside planeGroup3D to match the loaded flight. No-ops when the
    // right model is already up.
    function setPlaneModel3D() {
        if (typeof planeGroup3D === 'undefined' || !planeGroup3D || typeof THREE === 'undefined') return;
        const type = (typeof isGulfstreamFlight === 'function' && isGulfstreamFlight()) ? 'giv' : 'p3';
        const reg = noaaTailReg(type);
        if (planeModelGroup3D && planeModelType3D === type && planeModelGroup3D.userData.reg === reg) return;
        if (planeModelGroup3D) { planeGroup3D.remove(planeModelGroup3D); disposePlaneObject3D(planeModelGroup3D); }
        planeSpinners3D = [];
        planeModelType3D = type;
        planeModelGroup3D = type === 'giv' ? buildGIVModel(reg) : buildP3Model(reg);
        planeModelGroup3D.userData.reg = reg;
        planeGroup3D.add(planeModelGroup3D);
        if (typeof applyPlaneScale === 'function') applyPlaneScale();   // keep real-scale (if on) after a build/swap
    }
