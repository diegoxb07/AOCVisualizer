/* Mission Visualizer, DOM refs, sync-mode, 3D scene, control wiring
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order. */

    // drag and drop that keeps working while a panel is fullscreened
    ['dataDropZone', 'videoDropZone'].forEach(zoneId => {
        const zone = document.getElementById(zoneId);
        if (!zone) return;
        const input = zone.querySelector('input[type="file"]');
        
        zone.addEventListener('dragover', (e) => {
            e.preventDefault();
            zone.classList.add('border-accent', 'bg-elevated');
        });
        
        zone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            zone.classList.remove('border-accent', 'bg-elevated');
        });
        
        zone.addEventListener('drop', (e) => {
            e.preventDefault();
            zone.classList.remove('border-accent', 'bg-elevated');
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                input.files = e.dataTransfer.files;
                const event = new Event('change', { bubbles: true });
                input.dispatchEvent(event);
            }
        });
    });

    const canvas = document.getElementById('mapCanvas'), ctx = canvas.getContext('2d'), video = document.getElementById('radarVideo'), hud = document.getElementById('hudOverlay'), mapPlaceholder = document.getElementById('mapPlaceholder'), playPauseBtn = document.getElementById('playPauseBtn'), timelineSlider = document.getElementById('timelineSlider'), timelineTimeDisplay = document.getElementById('timelineTimeDisplay'), speedDownBtn = document.getElementById('speedDownBtn'), speedDisplayBtn = document.getElementById('speedDisplayBtn'), speedUpBtn = document.getElementById('speedUpBtn'), replayBtn = document.getElementById('replayBtn'), videoSyncMode = document.getElementById('videoSyncMode'), fullscreenBtn = document.getElementById('fullscreenBtn'), fullscreenMapBtn = document.getElementById('fullscreenMapBtn'), fullscreenVideoBtn = document.getElementById('fullscreenVideoBtn'), mapPanel = document.getElementById('mapPanel'), videoPanel = document.getElementById('videoPanel'), trackerModeSelect = document.getElementById('trackerModeSelect'), threeDContainer = document.getElementById('threeDContainer'), attitudeHud = document.getElementById('attitudeHud'), stickyBottomBar = document.getElementById('stickyBottomBar'), pathColorSelect = document.getElementById('pathColorSelect'), barbColorSelect = document.getElementById('barbColorSelect');

    function applySyncModeLock() {
        // On Auto-Sync the timeline window is driven by the video clock, so the user must NOT type start/end times.
        const isAuto = videoSyncMode.value === 'auto';
        const dataLoaded = allParsedData.length > 0;
        const startEl = document.getElementById('startTimeInput');
        const endEl = document.getElementById('endTimeInput');
        if (startEl) { startEl.disabled = isAuto || !dataLoaded; startEl.title = isAuto ? 'Turned off during Auto-Sync, since the timeline follows the MMR video clock' : ''; }
        if (endEl) { endEl.disabled = isAuto || !dataLoaded; endEl.title = isAuto ? 'Turned off during Auto-Sync, since the timeline follows the MMR video clock' : ''; }
        // the time fields open beside the sync dropdown in manual mode and fold away in Auto-Sync
        const fields = document.getElementById('manualTimeFields'); if (fields) fields.classList.toggle('show', !isAuto);
    }

    function evaluateAutoSyncDefault() {
        if (videoLoaded && allParsedData.length > 0) {
            videoSyncMode.value = 'auto'; document.getElementById('videoStartInput').disabled = true; document.getElementById('forceSyncBtn').style.display = 'inline-block';
            applySyncModeLock();
            forceOcrSyncNextTick = true; isManualSyncRequest = true;
            refreshSyncingIndicator();
            setTimeout(() => { if (!isPlaying) syncTelemetryToVideoClock(); }, 800);
        }
    }

    function showToast(message, duration = 8000) {
        const toast = document.getElementById('toastNotification'); document.getElementById('toastMessage').innerText = message; toast.classList.add('show'); setTimeout(() => { toast.classList.remove('show'); }, duration);
    }
    function flashAutoSyncLabel() {
        const label = document.getElementById('autosyncLabel'); label.classList.add('show'); setTimeout(() => { label.classList.remove('show'); }, 4000);
    }

    // the tab title and the share button, which needs a mission id. an archive load's id ends with
    // the storm as "(NAME)", which the tab title drops.
    function updateMissionHeader() {
        const rawId = (flightMetaData.id && flightMetaData.id !== 'Unknown') ? flightMetaData.id : '';
        const idPart = rawId.replace(/\s*\([^)]*\)\s*$/, '');
        document.title = (idPart ? idPart + ' · ' : '') + 'AOC Mission Visualizer';
        const shareBtn = document.getElementById('shareLinkBtn');
        if (shareBtn) shareBtn.disabled = !shareMissionId();
    }
    
    // the metric families that change unit away from S.I. one entry carries both halves of the
    // change, the factor for the value and the substitution for the axis label, so a metric can never
    // end up converted but still labelled metric. aviation marks the families the aviation units also
    // convert (feet and ft/min, with temperature and acceleration left in S.I). everything absent from
    // this table reads the same in every system (knots, millibars, degrees, g).
    const IMPERIAL_UNITS = [
        { keys: ['vtWnd', 'acVs'], aviation: true, convert: v => v * 196.8504, relabel: l => l.replace('(m/s)', '(ft/min)') },
        { keys: ['accZ'], aviation: false, convert: v => v / 0.3048, relabel: l => l.replace('(m/s²)', '(ft/s²)') },
        { keys: ['gpsAlt', 'radAlt', 'pAlt', 'dValue'], aviation: true, convert: v => v / 0.3048, relabel: l => l.replace('(m)', '(ft)') },
        { keys: ['tempr', 'dewpt'], aviation: false, convert: v => (v * 9 / 5) + 32, relabel: l => l.replace('(°C)', '(°F)') },
    ];

    // the unit system picked in settings: 'si', 'imperial', or 'aviation'.
    function unitSystem() {
        const el = document.getElementById('unitsSelect');
        return el ? el.value : 'si';
    }

    // the conversion entry for a metric under a unit system, or undefined when it reads in S.I.
    function unitConversionFor(key, sys) {
        if (sys !== 'imperial' && sys !== 'aviation') return undefined;
        const unit = IMPERIAL_UNITS.find(u => u.keys.includes(key));
        return unit && (sys === 'imperial' || unit.aviation) ? unit : undefined;
    }

    function unitConverted(key, sys) { return !!unitConversionFor(key, sys); }

    function getConvertedVal(val, key, sys) {
        if (val === null || val === undefined) return null;
        const unit = unitConversionFor(key, sys);
        return unit ? unit.convert(val) : val;
    }

    // the note for a chart or result showing these metrics, or '' when none of them changes faster
    // than the 1 Hz data
    function metricRateNote(keys) {
        return keys.some(k => METRIC_DEFS[k] && METRIC_DEFS[k].fast) ? '1 Hz data, so actual values may differ.' : '';
    }

    function getMetricLabel(key, sys) {
        const label = METRIC_DEFS[key].label;
        const unit = unitConversionFor(key, sys);
        return unit ? unit.relabel(label) : label;
    }

    // one reading written out for a readout: converted to the display unit and given the matching
    // suffix from units, [S.I, converted]. a missing channel reads as a bare NaN with no unit, so
    // a gap can never be mistaken for a measurement. used by the HUD and the point analysis report.
    function formatReading(val, key, dec, sys, units) {
        if (val === null || val === undefined) return 'NaN';
        return getConvertedVal(val, key, sys).toFixed(dec) + (unitConverted(key, sys) ? units[1] : units[0]);
    }

    // 2D tracker aircraft glyphs: top-down silhouettes in a flight-tracker style, a white fill with a
    // thin dark outline. coordinate frame: nose at +X (about x=24), span along Y, roughly 55 units
    // long, so the heading arrows and the nose wind barb line up as before. each part is a Path2D
    // built once; every part is stroked wide first and then filled over, so the seams between parts
    // vanish and only the outer edge of the whole silhouette keeps an outline.
    const PLANE_FILL = '#ffffff', PLANE_LINE = '#1c1c1c', PLANE_DETAIL = '#9a9a9a', PLANE_OUTLINE_W = 0.9;

    // a mirrored part: pts lists the top half (y <= 0) from the centerline round to the centerline,
    // as [cmd, ...coords] steps ('M', 'L', 'Q', 'C'); the bottom half is the same steps reflected
    function planeMirrorPath(steps) {
        const p = new Path2D();
        const run = (flip) => steps.forEach(([cmd, ...a]) => {
            const v = a.map((n, i) => (i % 2 ? n * flip : n));
            if (cmd === 'M') (flip > 0 ? p.moveTo(v[0], v[1]) : p.lineTo(v[0], v[1]));
            else if (cmd === 'L') p.lineTo(v[0], v[1]);
            else if (cmd === 'Q') p.quadraticCurveTo(v[0], v[1], v[2], v[3]);
            else if (cmd === 'C') p.bezierCurveTo(v[0], v[1], v[2], v[3], v[4], v[5]);
        });
        run(1);
        // walk the bottom half back from the tail to the nose so the outline stays one loop
        const rev = [];
        for (let i = steps.length - 1; i > 0; i--) {
            const [cmd, ...a] = steps[i];
            const prevEnd = steps[i - 1].slice(-2);
            if (cmd === 'L' || cmd === 'M') rev.push(['L', prevEnd[0], prevEnd[1]]);
            else if (cmd === 'Q') rev.push(['Q', a[0], a[1], prevEnd[0], prevEnd[1]]);
            else if (cmd === 'C') rev.push(['C', a[2], a[3], a[0], a[1], prevEnd[0], prevEnd[1]]);
        }
        const last = steps[steps.length - 1].slice(-2);
        p.lineTo(last[0], -last[1]);
        rev.forEach(([cmd, ...a]) => {
            const v = a.map((n, i) => (i % 2 ? -n : n));
            if (cmd === 'L') p.lineTo(v[0], v[1]);
            else if (cmd === 'Q') p.quadraticCurveTo(v[0], v[1], v[2], v[3]);
            else if (cmd === 'C') p.bezierCurveTo(v[0], v[1], v[2], v[3], v[4], v[5]);
        });
        p.closePath();
        return p;
    }
    // one side's part (a wing, a nacelle) drawn on the top side and copied to the bottom side
    function planeSidePath(build) {
        const p = new Path2D();
        build(p, 1); build(p, -1);
        return p;
    }
    function planeCapsule(p, x0, x1, cy, hw) {
        p.moveTo(x1, cy - hw);
        p.lineTo(x0 + hw, cy - hw);
        p.arc(x0 + hw, cy, hw, -Math.PI / 2, Math.PI / 2, true);
        p.lineTo(x1, cy + hw);
        p.arc(x1, cy, hw, Math.PI / 2, -Math.PI / 2, true);
        p.closePath();
    }
    function drawPlaneSilhouette(c, parts, details) {
        c.save();
        c.lineJoin = 'round'; c.lineCap = 'round';
        c.strokeStyle = PLANE_LINE; c.lineWidth = PLANE_OUTLINE_W * 2;
        parts.forEach(p => c.stroke(p));
        c.fillStyle = PLANE_FILL;
        parts.forEach(p => c.fill(p));
        if (details) details(c);
        c.restore();
    }

    const P3_PARTS = (() => {
        const fuselage = planeMirrorPath([
            ['M', 24, 0], ['C', 24, -1.7, 22.2, -2.7, 19, -2.75], ['L', -12, -2.75],
            ['C', -17.5, -2.7, -22.5, -1.8, -25.5, -0.95], ['L', -30.6, -0.5], ['Q', -31.6, -0.4, -31.7, 0]
        ]);
        const wings = planeSidePath((p, s) => {
            p.moveTo(5.8, -2.5 * s); p.lineTo(2.4, -21.6 * s);
            p.quadraticCurveTo(1.4, -22.8 * s, -0.4, -22.6 * s);
            p.lineTo(-1.6, -21.8 * s); p.lineTo(-4.6, -2.5 * s); p.closePath();
        });
        const nacelles = planeSidePath((p, s) => {
            planeCapsule(p, -5.2, 10, -7.2 * s, 1.15);
            planeCapsule(p, -4.2, 9, -14.6 * s, 1.05);
        });
        const tailplane = planeSidePath((p, s) => {
            p.moveTo(-18.8, -1.3 * s); p.lineTo(-22, -9.4 * s);
            p.quadraticCurveTo(-22.6, -10 * s, -23.6, -9.8 * s);
            p.lineTo(-25.2, -9.2 * s); p.lineTo(-25.6, -1.1 * s); p.closePath();
        });
        return [wings, tailplane, nacelles, fuselage];
    })();

    function drawP3Orion(c) {
        drawPlaneSilhouette(c, P3_PARTS, (c) => {
            // propeller discs ahead of each nacelle, faint so the silhouette stays clean
            c.strokeStyle = 'rgba(28, 28, 28, 0.45)'; c.lineWidth = 0.7;
            [[11.3, 7.2], [10.2, 14.6]].forEach(([x, y]) => {
                [y, -y].forEach(cy => { c.beginPath(); c.moveTo(x, cy - 4.3); c.lineTo(x, cy + 4.3); c.stroke(); });
            });
            // the fin seen from above, and the cockpit glazing
            c.strokeStyle = PLANE_DETAIL; c.lineWidth = 0.9;
            c.beginPath(); c.moveTo(-17.5, 0); c.lineTo(-26.5, 0); c.stroke();
            c.fillStyle = PLANE_LINE;
            c.beginPath(); c.moveTo(20.4, -1.75); c.quadraticCurveTo(22.4, 0, 20.4, 1.75); c.lineTo(19.3, 1.55); c.quadraticCurveTo(20.6, 0, 19.3, -1.55); c.closePath(); c.fill();
        });
    }

    // G-IV (NOAA49) glyph, same frame as the P-3: swept wings with winglets, two engines on the
    // aft fuselage, and a T-tail; picked over the P-3 by isGulfstreamFlight()
    const GIV_PARTS = (() => {
        const fuselage = planeMirrorPath([
            ['M', 25.5, 0], ['C', 25.5, -1.5, 23.4, -2.4, 19.5, -2.45], ['L', -11, -2.45],
            ['C', -17, -2.4, -23.5, -1.6, -27.4, -0.75], ['Q', -28.6, -0.4, -28.8, 0]
        ]);
        const wings = planeSidePath((p, s) => {
            p.moveTo(4.4, -2.2 * s); p.lineTo(-11.2, -21.2 * s);
            p.lineTo(-12.3, -22.6 * s); p.quadraticCurveTo(-13.1, -23.2 * s, -13.6, -22.4 * s);
            p.lineTo(-14.6, -21 * s); p.lineTo(-8.6, -8.2 * s); p.lineTo(-9.8, -2.2 * s); p.closePath();
        });
        const engines = planeSidePath((p, s) => { planeCapsule(p, -18.6, -9.6, -4.9 * s, 1.95); });
        const tailplane = planeSidePath((p, s) => {
            p.moveTo(-23.2, -0.8 * s); p.lineTo(-28.2, -9.4 * s);
            p.quadraticCurveTo(-28.9, -10.1 * s, -29.8, -9.7 * s);
            p.lineTo(-30.6, -9 * s); p.lineTo(-29.6, -0.8 * s); p.closePath();
        });
        return [wings, tailplane, engines, fuselage];
    })();

    function drawGulfstreamIV(c) {
        drawPlaneSilhouette(c, GIV_PARTS, (c) => {
            // engine intakes, the fin seen from above, and the cockpit glazing
            c.strokeStyle = PLANE_DETAIL; c.lineWidth = 0.8;
            [4.9, -4.9].forEach(cy => { c.beginPath(); c.moveTo(-9.9, cy - 1.4); c.lineTo(-9.9, cy + 1.4); c.stroke(); });
            c.lineWidth = 0.9;
            c.beginPath(); c.moveTo(-20.5, 0); c.lineTo(-28.6, 0); c.stroke();
            c.fillStyle = PLANE_LINE;
            c.beginPath(); c.moveTo(21.8, -1.6); c.quadraticCurveTo(23.7, 0, 21.8, 1.6); c.lineTo(20.7, 1.45); c.quadraticCurveTo(21.9, 0, 20.7, -1.45); c.closePath(); c.fill();
        });
    }

    // True when the loaded flight is the Gulfstream: aircraft letter N in the AOC
    // mission id (e.g. 20240826N1), or an archive aircraft/tail string naming it.
    function isGulfstreamFlight() {
        const id = flightMetaData.id || '', ac = flightMetaData.aircraft || '';
        return /\d{8}N\d/i.test(id) || /gulfstream|\bg-?iv\b|\bn49/i.test(ac + ' ' + id);
    }

    // White tropical-cyclone symbol (disc + spiral arms above depression strength) carrying its
    // dark category label, cached per label; the mesh material tints the white per intensity
    // while the label stays dark and readable. Drawn flat on the sea, never billboarded or spun.
    // Estimated-current-center marker on the 3D best track: a cyclone disc + spiral arms moved
    // along the track to the playback time and spun each frame (animate3D). _stormNowLabel caches
    // the disc's drawn category so its texture is only rebuilt when the interpolated intensity
    // crosses a category boundary.
    let stormNowDisc3D = null, stormNowArms3D = null, stormNowRing3D = null, _stormNowLabel = '';
    let _stormSymTex = {};
    // The symbols lie flat on the map and are read from a low camera, so they sample at a grazing
    // angle, which is what smears them. Anisotropy is the setting that addresses that; trilinear
    // alone still blurs along the viewing axis.
    function stormTexFrom(cv) {
        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = (renderer3D && renderer3D.capabilities) ? renderer3D.capabilities.getMaxAnisotropy() : 1;
        tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
        return tex;
    }
    // The disc and its category letter. Kept apart from the arms so the current fix can turn its
    // arms while the letter stays square to the map and readable.
    function stormSymbolTex(label) {
        if (_stormSymTex[label]) return _stormSymTex[label];
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
        const c = cv.getContext('2d');
        c.fillStyle = '#ffffff';
        c.beginPath(); c.arc(128, 128, 68, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#0b1220'; c.font = '700 72px sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(label, 128, 132);
        _stormSymTex[label] = stormTexFrom(cv);
        return _stormSymTex[label];
    }
    // The two spiral arms on their own quad, on the same 256 grid as the disc so they line up.
    function stormArmsTex() {
        if (_stormSymTex.__arms) return _stormSymTex.__arms;
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
        const c = cv.getContext('2d');
        c.strokeStyle = '#ffffff'; c.lineCap = 'round'; c.lineWidth = 26;
        c.beginPath(); c.arc(128, 128, 88, -0.3, 1.5); c.stroke();
        c.beginPath(); c.arc(128, 128, 88, Math.PI - 0.3, Math.PI + 1.5); c.stroke();
        _stormSymTex.__arms = stormTexFrom(cv);
        return _stormSymTex.__arms;
    }

    // The flight track at a set width on screen. Browsers draw every WebGL line 1 px wide whatever
    // LineBasicMaterial.linewidth asks for, so each segment is a camera-facing quad instead. The quads
    // are instances that read their two ends from one shared list of points, so the track takes no
    // more memory than the thin line did.
    const TRACK_3D_PX = 3;
    function flightTrackLine3D(pts, colors) {
        const xyz = new Float32Array(pts.length * 3);
        pts.forEach((p, i) => { xyz[i * 3] = p.x; xyz[i * 3 + 1] = p.y; xyz[i * 3 + 2] = p.z; });
        const geo = new THREE.InstancedBufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3));
        geo.setIndex([0, 2, 1, 2, 3, 1]);
        const pb = new THREE.InstancedInterleavedBuffer(xyz, 3, 1), cb = new THREE.InstancedInterleavedBuffer(new Float32Array(colors), 3, 1);
        geo.setAttribute('segA', new THREE.InterleavedBufferAttribute(pb, 3, 0));
        geo.setAttribute('segB', new THREE.InterleavedBufferAttribute(pb, 3, 3));
        geo.setAttribute('colA', new THREE.InterleavedBufferAttribute(cb, 3, 0));
        geo.setAttribute('colB', new THREE.InterleavedBufferAttribute(cb, 3, 3));
        geo.instanceCount = Math.max(0, pts.length - 1);
        const size = new THREE.Vector2(), res = { value: size }, px = { value: TRACK_3D_PX };
        const line = new THREE.Mesh(geo, new THREE.ShaderMaterial({
            uniforms: { res, px }, side: THREE.DoubleSide,
            vertexShader: `
                #include <common>
                #include <logdepthbuf_pars_vertex>
                attribute vec3 segA; attribute vec3 segB; attribute vec3 colA; attribute vec3 colB;
                uniform vec2 res; uniform float px; varying vec3 vCol;
                void main() {
                    vec4 a = modelViewMatrix * vec4(segA, 1.0), b = modelViewMatrix * vec4(segB, 1.0);
                    float near = -0.01;   // an end behind the camera is pulled up to just in front of it
                    if (a.z > near && b.z < near) a = mix(b, a, (near - b.z) / (a.z - b.z));
                    else if (b.z > near && a.z < near) b = mix(a, b, (near - a.z) / (b.z - a.z));
                    vec4 ca = projectionMatrix * a, cb = projectionMatrix * b;
                    vec2 dir = (cb.xy / cb.w - ca.xy / ca.w) * res;
                    dir = length(dir) > 0.0001 ? normalize(dir) : vec2(1.0, 0.0);
                    vec4 c = position.x < 0.5 ? ca : cb;
                    // half a pixel of overlap at each end closes the seam where segments turn
                    vec2 off = vec2(-dir.y, dir.x) * position.y * px + dir * (position.x < 0.5 ? -0.5 : 0.5);
                    c.xy += off / res * c.w;
                    vCol = position.x < 0.5 ? colA : colB;
                    gl_Position = c;
                    #include <logdepthbuf_vertex>
                }`,
            fragmentShader: `
                #include <common>
                #include <logdepthbuf_pars_fragment>
                varying vec3 vCol;
                void main() {
                    #include <logdepthbuf_fragment>
                    gl_FragColor = vec4(vCol, 1.0);
                }`
        }));
        line.frustumCulled = false;
        line.onBeforeRender = (r) => { r.getDrawingBufferSize(size); px.value = TRACK_3D_PX * r.getPixelRatio(); };
        return line;
    }

    // Home camera offset from the aircraft (the orbit target): close enough that the airframe
    // fills the view on open. The per-frame follow keeps whatever offset the user orbits to;
    // reset3DView() snaps back to this one.
    // Offset to one side rather than square behind, so the airframe reads with some depth to it.
    // Its length is the home orbit distance (dollyCameraForScale reads it as one).
    const CAM3D_HOME = { x: 0.30, y: 0.28, z: 0.60 };
    // Storm layer sizes, as a fraction of the camera's distance to each piece, so the layer reads the
    // same at any zoom and for any storm. The ribbon stays a thin line against the symbols.
    const STORM_SYM_SCALE = 0.080;
    const STORM_SYM_MAX_K = 2.2;    // world-size ceiling: beyond it far fixes stop growing and recede normally
    const STORM_SYM_TILT = 0.35;    // slight pitch toward the camera so category labels read at low angles
    const STORM_RIBBON_SCALE = 0.013;
    // scratch axes/quaternions for the per-frame symbol orientation, allocated once
    const _stormAxisX = new THREE.Vector3(1, 0, 0), _stormAxisY = new THREE.Vector3(0, 1, 0);
    const _stormQYaw = new THREE.Quaternion(), _stormQTilt = new THREE.Quaternion(), _stormQSpin = new THREE.Quaternion();
    const _stormNowAt = new THREE.Vector3();   // the estimated-center marker's current world position
    const STORM_RIBBON_OPACITY = 0.55;   // the ribbon reads through; the symbols stay solid
    // Clearance of the whole layer above the drawn ground, or above the sea over water. renderOrder
    // stacks the pieces and none of them write depth, so they need no gaps between each other.
    const STORM_LAYER_Y = 0.05;
    const STORM_ROW_STEP = 0.3;     // longest gap between ribbon rows, finer than the terrain mesh
    // The terrain mesh's own height at a scene point, read from its triangles so it matches what is
    // drawn between the grid points. 0 (sea level) off the mesh or before the terrain loads.
    let _stormGround = null;   // { pos, n }: the mesh's vertices, n x n in rows from south to north
    function drawnGroundY(x, z) {
        const g = _stormGround; if (!g) return 0;
        const pos = g.pos, n = g.n, last = n * n - 1;
        const x0 = pos.getX(0), z0 = pos.getZ(0);
        const fx = (x - x0) / (pos.getX(last) - x0) * (n - 1), fz = (z - z0) / (pos.getZ(last) - z0) * (n - 1);
        if (!(fx >= 0 && fz >= 0 && fx <= n - 1 && fz <= n - 1)) return 0;
        const ix = Math.min(n - 2, Math.floor(fx)), iz = Math.min(n - 2, Math.floor(fz)), tx = fx - ix, tz = fz - iz, a = iz * n + ix;
        const yb = pos.getY(a + 1), yc = pos.getY(a + n);
        if (tx + tz <= 1) { const ya = pos.getY(a); return ya + (yb - ya) * tx + (yc - ya) * tz; }
        const yd = pos.getY(a + n + 1);
        return yd + (yc - yd) * (1 - tx) + (yb - yd) * (1 - tz);
    }
    // Highest ground, or the sea, across a ribbon row: the middle, both edges and halfway to each.
    // (ax, az) is the unit direction across the ribbon.
    function stormRowY(p, ax, az, half) {
        let m = 0;
        for (let i = -2; i <= 2; i++) m = Math.max(m, drawnGroundY(p.x + ax * half * i / 2, p.z + az * half * i / 2));
        return m + STORM_LAYER_Y;
    }
    // Highest ground, or the sea, under a whole symbol of size k, on rings STORM_ROW_STEP apart at most.
    function stormSymbolY(x, z, k) {
        const rad = k * 0.42;   // the arms reach 0.40 of the symbol's width from its center
        let m = Math.max(0, drawnGroundY(x, z));
        const rings = Math.max(2, Math.ceil(rad / STORM_ROW_STEP));
        for (let i = 1; i <= rings; i++) {
            const d = rad * i / rings, n = 8 * i;
            for (let j = 0; j < n; j++) m = Math.max(m, drawnGroundY(x + d * Math.cos(j / n * 2 * Math.PI), z + d * Math.sin(j / n * 2 * Math.PI)));
        }
        return m + STORM_LAYER_Y;
    }
    // The live symbol's ring, on the same 256 grid as the disc: the 2D map's blue just inside the
    // disc's edge, with a thin dark edge that keeps it clear over the ocean. On its own quad so the
    // disc's category tint never reaches it.
    function stormRingTex() {
        if (_stormSymTex.__ring) return _stormSymTex.__ring;
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
        const c = cv.getContext('2d');
        c.strokeStyle = '#0b1220'; c.lineWidth = 4; c.beginPath(); c.arc(128, 128, 69, 0, Math.PI * 2); c.stroke();
        c.strokeStyle = '#38bdf8'; c.lineWidth = 15; c.beginPath(); c.arc(128, 128, 60, 0, Math.PI * 2); c.stroke();
        _stormSymTex.__ring = stormTexFrom(cv);
        return _stormSymTex.__ring;
    }
    function reset3DView() {
        if (!threeDInitialized || !controls3D) return;
        if (planeGroup3D) { settleControls3D(); followAircraft3D = true; controls3D.target.copy(planeGroup3D.position); }
        if (realScale3D && typeof realScaleCamDistance === 'function') {
            // real-scale: keep the home viewing angle but pull in to frame the tiny plane, not the far preset
            const dir = new THREE.Vector3(CAM3D_HOME.x, CAM3D_HOME.y, CAM3D_HOME.z).normalize().multiplyScalar(realScaleCamDistance());
            camera3D.position.copy(controls3D.target).add(dir);
        } else {
            camera3D.position.set(controls3D.target.x + CAM3D_HOME.x, controls3D.target.y + CAM3D_HOME.y, controls3D.target.z + CAM3D_HOME.z);
        }
        controls3D.update();
    }

    function init3D() {
        if (threeDInitialized) return;
        const w = threeDContainer.clientWidth || canvas.width, h = threeDContainer.clientHeight || canvas.height, aspect = w / (h || 1);
        scene3D = new THREE.Scene(); scene3D.background = new THREE.Color(scene3DBgColor());
        // haze toward the horizon in the background colour, for depth; animate3D sets its range from
        // the camera distance each frame
        scene3D.fog = new THREE.Fog(scene3DBgColor(), 60, 260);
        // Near clip is tiny so the camera can dolly right up to the aircraft (scaled 0.06, so
        // small in world units that a default near plane clips it before the camera gets close);
        // the huge near/far span uses a logarithmic depth buffer to stay z-fight-free.
        camera3D = new THREE.PerspectiveCamera(45, aspect, 0.001, 50000);
        camera3D.position.set(CAM3D_HOME.x, CAM3D_HOME.y, CAM3D_HOME.z);   // starts zoomed into the aircraft, no scroll-in needed
        renderer3D = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, logarithmicDepthBuffer: true });
        // Render at the display's true pixel density (capped at 2x) so the 3D view is crisp on retina
        // screens and, since Record Clip composites this canvas, so recorded 3D footage is sharp too.
        renderer3D.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
        renderer3D.setSize(w, h); threeDContainer.insertBefore(renderer3D.domElement, threeDContainer.firstChild);
        controls3D = new THREE.OrbitControls(camera3D, renderer3D.domElement); controls3D.enableDamping = true;
        controls3D.minDistance = 0.02;   // let the user get right in on the aircraft without dollying through the target
        // Stop following once the user pans the aircraft out from under the orbit target, which
        // surfaces the recenter button. Of the OrbitControls gestures only pan (right-drag, or a
        // two-finger drag) moves the target; orbit and dolly keep the aircraft centered, so they
        // leave following on.
        controls3D.addEventListener('change', () => {
            if (!followAircraft3D || !planeGroup3D) return;
            if (controls3D.target.distanceTo(planeGroup3D.position) < 1e-6) return;
            followAircraft3D = false;
            if (typeof updateFollowButton === 'function') updateFollowButton();
        });
        scene3D.add(new THREE.AmbientLight(0xffffff, 0.6)); const dirLight = new THREE.DirectionalLight(0xffffff, 0.8); dirLight.position.set(10, 20, 10); scene3D.add(dirLight);
        planeGroup3D = new THREE.Group(); planeGroup3D.scale.set(0.06, 0.06, 0.06); scene3D.add(planeGroup3D);
        // the airframe itself (WP-3D or G-IV per the loaded flight) is built by js/07b-plane-models.js
        if (typeof setPlaneModel3D === 'function') setPlaneModel3D();
        // Direction arrow: shaft + a cone HEAD whose apex points forward (-Z, this model's nose
        // direction). The cone's local apex is at +Y, so it needs a NEGATIVE X rotation to face -Z.
        const buildDirectionArrow = (color, scale, standoff, opacity) => {
            const mat = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity });
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.2, 8), mat); shaft.rotation.x = Math.PI / 2; shaft.position.z = -standoff - 0.6;
            const head = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.4, 8), mat); head.rotation.x = -Math.PI / 2; head.position.z = -standoff - 1.4;
            const group = new THREE.Group(); group.add(shaft, head); group.scale.set(scale, scale, scale);
            return group;
        };
        // Ground track: blue, standing out ahead of the airframe so it never overlaps it (the
        // standoff is pre-scale, so it rises as the scale shrinks to hold the same clearance).
        trackArrow3D = buildDirectionArrow(0x3da5ff, 0.12, 3.3, 1); scene3D.add(trackArrow3D);
        // True heading: yellow and slightly smaller, nested inside the track arrow's world-space
        // span, so it hides within the blue when the two agree and appears only when they
        // diverge; scene-level (not planeGroup3D) so it stays a clean world-space compass pointer.
        headingArrow3D = buildDirectionArrow(0xffd400, 0.10, 4.0, 0.8); scene3D.add(headingArrow3D);
        scene3D.add(threeMapGroup); scene3D.add(threeMarkersGroup);
        function animate3D() {
            requestAnimationFrame(animate3D); if (controls3D) controls3D.update();
            // props spin only while playback runs; pausing freezes them with everything else
            if (typeof planeSpinners3D !== 'undefined' && isPlaying) for (let i = 0; i < planeSpinners3D.length; i++) planeSpinners3D[i].rotation.z += 0.3;
            // the state the plane is over: one label at that state's own centre. Runs before the
            // country labels, which read _stateLabelIdx to stand down under it.
            if (_stateLabels.length) {
                const in3dS = !trackerModeSelect || trackerModeSelect.value === '3d';
                const row = (in3dS && filteredData.length) ? filteredData[currentIdx] : null;
                const sIdx = row ? stateIndexAt(row.lat, row.lon) : -1;
                if (sIdx !== _stateLabelIdx) {
                    if (_stateLabelIdx >= 0) _stateLabels[_stateLabelIdx].mesh.visible = false;
                    if (sIdx >= 0) _stateLabels[sIdx].mesh.visible = true;
                    _stateLabelIdx = sIdx;
                }
                // Size and facing follow the camera, the anchor never does. Yaw puts the text across
                // the view; pitching by the camera's elevation lays the name flat from straight above
                // and stands it up as the camera drops to the horizon.
                if (sIdx >= 0 && camera3D) {
                    const sl = _stateLabels[sIdx], a = sl.at;
                    const dx = camera3D.position.x - a.x, dy = camera3D.position.y - a.y, dz = camera3D.position.z - a.z;
                    const k = (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1) * 0.045;
                    const elev = Math.atan2(dy, Math.hypot(dx, dz));
                    sl.mesh.scale.set(k, k, 1);
                    sl.mesh.rotation.set(0, 0, 0);
                    sl.mesh.rotateY(Math.atan2(dx, dz));
                    sl.mesh.rotateX(-elev);
                    // it turns about its middle, so shift up by its half-height against the vertical,
                    // or standing it up puts its lower half through the terrain
                    sl.mesh.position.set(a.x, a.y + (k / 2) * Math.cos(elev), a.z);
                    // a name behind the TDR radar hides behind it
                    sl.mesh.visible = !(typeof tdrOccludes === 'function' && tdrOccludes(a));
                }
            }
            // Storm symbols and ribbon hold one screen size off camera distance, capped at
            // STORM_SYM_MAX_K so far fixes stop growing in world size and recede normally. Each
            // symbol also yaws toward the camera and pitches up slightly (STORM_SYM_TILT) so the
            // category labels read at low viewing angles. The moving estimated-center marker below
            // composes its cyclonic spin on top of that same orientation.
            if (camera3D && (_stormSyms.length || _stormStrips.length)) {
                const cp = camera3D.position;
                _stormQTilt.setFromAxisAngle(_stormAxisX, STORM_SYM_TILT);
                for (let i = 0; i < _stormSyms.length; i++) {
                    const s = _stormSyms[i], k = Math.min(STORM_SYM_MAX_K, (cp.distanceTo(s.at) || 1) * STORM_SYM_SCALE);
                    s.mesh.scale.set(k, 1, k);
                    // lift with size and tilt so the tipped lower edge stays above the ground
                    s.mesh.position.y = stormSymbolY(s.at.x, s.at.z, k) + (k / 2) * Math.sin(STORM_SYM_TILT);
                    _stormQYaw.setFromAxisAngle(_stormAxisY, Math.atan2(cp.x - s.at.x, cp.z - s.at.z));
                    s.mesh.quaternion.copy(_stormQYaw).multiply(_stormQTilt);
                }
                for (let i = 0; i < _stormStrips.length; i++) {
                    // each row across the strip takes the width for its own distance, so the ribbon is
                    // one even width on screen and the two halves of a leg meet at the same width. the row
                    // is set above the highest ground across that width.
                    const s = _stormStrips[i], pos = s.mesh.geometry.attributes.position;
                    for (let r = 0; r < s.rows.length; r++) {
                        const half = (cp.distanceTo(s.rows[r]) || 1) * STORM_RIBBON_SCALE / 2;
                        pos.setX(r * 2, -half); pos.setX(r * 2 + 1, half);
                        const y = stormRowY(s.rows[r], s.ax, s.az, half);
                        pos.setY(r * 2, y); pos.setY(r * 2 + 1, y);
                    }
                    pos.needsUpdate = true;
                }
                // Estimated storm center now (interpStormCenter, via updateStormNowMarker): one
                // cyclone symbol moved smoothly along the track to the playback time, its arms spun
                // cyclonically (+y turns counterclockwise seen from above, the northern-hemisphere
                // sense). Placed here each frame rather than pinned to a fix.
                const est = (typeof stormNow !== 'undefined') ? stormNow : null;
                const showNow = !!(est && showStormTrack);
                if (stormNowDisc3D) stormNowDisc3D.visible = showNow;
                if (stormNowArms3D) stormNowArms3D.visible = showNow && est.windKt >= 34;
                if (stormNowRing3D) stormNowRing3D.visible = showNow;
                if (showNow && stormNowDisc3D) {
                    const c = get3DCoord(est.lon, est.lat, 0);
                    const lbl = stormCatLabel(est.windKt);
                    if (lbl !== _stormNowLabel) { stormNowDisc3D.material.map = stormSymbolTex(lbl || ' '); stormNowDisc3D.material.needsUpdate = true; _stormNowLabel = lbl; }
                    const nowCol = stormWindColor(est.windKt);
                    stormNowDisc3D.material.color.set(nowCol); stormNowArms3D.material.color.set(nowCol);
                    _stormNowAt.set(c.x, STORM_LAYER_Y + Math.max(0, drawnGroundY(c.x, c.z)), c.z);
                    const k = Math.min(STORM_SYM_MAX_K, (cp.distanceTo(_stormNowAt) || 1) * STORM_SYM_SCALE);
                    const yy = stormSymbolY(c.x, c.z, k) + (k / 2) * Math.sin(STORM_SYM_TILT);
                    _stormQYaw.setFromAxisAngle(_stormAxisY, Math.atan2(cp.x - c.x, cp.z - c.z));
                    stormNowDisc3D.position.set(c.x, yy, c.z);
                    stormNowDisc3D.scale.set(k, 1, k);
                    stormNowDisc3D.quaternion.copy(_stormQYaw).multiply(_stormQTilt);
                    stormNowRing3D.position.copy(stormNowDisc3D.position);
                    stormNowRing3D.scale.copy(stormNowDisc3D.scale);
                    stormNowRing3D.quaternion.copy(stormNowDisc3D.quaternion);
                    if (stormNowArms3D.visible) {
                        stormNowArms3D.position.set(c.x, yy, c.z);
                        stormNowArms3D.scale.set(k, 1, k);
                        _stormQSpin.setFromAxisAngle(_stormAxisY, (est.lat < 0 ? -1 : 1) * (performance.now() / 12000) * 2 * Math.PI);
                        stormNowArms3D.quaternion.copy(_stormQYaw).multiply(_stormQTilt).multiply(_stormQSpin);
                    }
                }
            }
            // country labels: placed at the nearest coastline point to the plane, only while that coast is in
            // range, and scale with camera distance so they stay a constant readable size at any altitude.
            if (_countryLabels.length) {
                const in3d = !trackerModeSelect || trackerModeSelect.value === '3d';
                const show = in3d && camera3D && planeGroup3D && filteredData.length;
                const px = show ? planeGroup3D.position.x : 0, pz = show ? planeGroup3D.position.z : 0, R0 = 26, R1 = 74;
                for (let i = 0; i < _countryLabels.length; i++) {
                    const cl = _countryLabels[i];
                    if (!show) { cl.sprite.visible = false; continue; }
                    // a named state already names the country, so the US label is hidden over one
                    if (cl.isUSA && _stateLabelIdx >= 0) { cl.sprite.visible = false; continue; }
                    let best = Infinity, bx = 0, by = 0, bz = 0;
                    for (let k = 0; k < cl.pts.length; k++) { const p = cl.pts[k]; const dx = px - p.x, dz = pz - p.z, dd = dx * dx + dz * dz; if (dd < best) { best = dd; bx = p.x; by = p.y; bz = p.z; } }
                    const dist = Math.sqrt(best);
                    if (dist < R1) {
                        cl.sprite.visible = true;
                        const camDist = camera3D.position.distanceTo(cl.sprite.position.set(bx, by, bz)) || 1;
                        const sc = camDist * 0.032;
                        cl.sprite.position.y = by + sc * 0.7;
                        cl.sprite.scale.set(sc * cl.aspect, sc, 1);
                        cl.mat.opacity = dist <= R0 ? 1 : (R1 - dist) / (R1 - R0);
                        if (typeof tdrOccludes === 'function' && tdrOccludes(cl.sprite.position)) cl.sprite.visible = false;
                    } else cl.sprite.visible = false;
                }
            }
            // city names lie flat on the ground near the plane (the major cities out to a wider reach),
            // faded at the edge of that reach and turned about the vertical so they read upright
            if (_cityLabels.length && camera3D && planeGroup3D) {
                const in3dC = !trackerModeSelect || trackerModeSelect.value === '3d';
                const px = planeGroup3D.position.x, pz = planeGroup3D.position.z;
                for (let i = 0; i < _cityLabels.length; i++) {
                    const cl = _cityLabels[i];
                    const R1 = cl.big ? 90 : 45, R0 = R1 * 0.7;   // world units, 20 per degree
                    const dist = Math.hypot(cl.at.x - px, cl.at.z - pz);
                    if (!in3dC || !filteredData.length || dist >= R1) { cl.mesh.visible = false; continue; }
                    cl.mesh.visible = !(typeof tdrOccludes === 'function' && tdrOccludes(cl.at));
                    cl.mesh.rotation.y = Math.atan2(camera3D.position.x - cl.at.x, camera3D.position.z - cl.at.z);
                    cl.mat.opacity = dist <= R0 ? 1 : (R1 - dist) / (R1 - R0);
                }
            }
            // the haze stays clear out to a few camera distances from the view's center, so the
            // ground near the aircraft is crisp at any zoom and only the far ground fades
            if (scene3D.fog && camera3D && controls3D) {
                const cd = camera3D.position.distanceTo(controls3D.target) || 1;
                scene3D.fog.near = Math.max(60, cd * 2.5);
                scene3D.fog.far = Math.max(260, cd * 9);
            }
            // hill shading strength (terrainShadeK, js/07c-terrain.js) from the camera's angle above the
            // horizon: none at 35 degrees and steeper, easing in to full at 10 degrees and lower
            if (typeof terrainShadeK !== 'undefined' && camera3D && controls3D) {
                const dx = camera3D.position.x - controls3D.target.x, dz = camera3D.position.z - controls3D.target.z;
                const elev = Math.atan2(camera3D.position.y - controls3D.target.y, Math.hypot(dx, dz)) * 180 / Math.PI;
                const t = Math.max(0, Math.min(1, (35 - elev) / 25));
                terrainShadeK.value = t * t * (3 - 2 * t);
            }
            renderer3D.render(scene3D, camera3D);
        }
        animate3D(); threeDInitialized = true;
    }

    // Real-scale toggle (a Filters checkbox): draw the 3D airframe at its true size against the world
    // instead of the default enlarged glyph. Real fuselage lengths per type, defaulting to the WP-3D
    // when the aircraft is unknown; at 20 units/deg the model is tiny, so it only reads once dollied in.
    let realScale3D = false;
    let _borderLines = [];      // { line, mat, box, base } coastline/border lines, faded by distance to the plane
    let _countryLabels = [];    // { sprite, mat, aspect, pts, isUSA } country name labels shown near visible coastlines
    let _cityLabels = [];       // { mesh, mat, at, big } city names lying flat on the ground, shown near the plane
    let _stateLabels = [];      // { mesh, mat, rings, bbox } flat US state names, lying on the basemap
    let _stateLabelIdx = -1;    // index into _stateLabels of the state under the plane, -1 = none
    let _stormSyms = [];        // { mesh, at } storm fix symbols, held to one screen size by camera distance
    let _stormStrips = [];      // { mesh, rows, ax, az } storm ribbon legs; rows = world point of each row, (ax, az) = unit direction across
    let followAircraft3D = true;   // the 3D twin of followAircraft2D: update3DFrame only re-centers while it is set
    let _reframeRealScale = false;   // set when the plane is (re)built with real-scale on; consumed once the plane is positioned (update3DFrame)
    const PLANE_REAL_LEN_M = { p3: 35.61, giv: 26.90 };
    function planeModelLocalLength() {
        if (typeof planeGroup3D === 'undefined' || !planeGroup3D || typeof planeModelGroup3D === 'undefined' || !planeModelGroup3D || typeof THREE === 'undefined') return 0;
        // measure the airframe in planeGroup-local units, independent of the group's live attitude/scale
        const q = planeGroup3D.quaternion.clone(), s = planeGroup3D.scale.clone();
        planeGroup3D.quaternion.identity(); planeGroup3D.scale.set(1, 1, 1); planeGroup3D.updateMatrixWorld(true);
        const size = new THREE.Vector3();
        new THREE.Box3().setFromObject(planeModelGroup3D).getSize(size);
        planeGroup3D.quaternion.copy(q); planeGroup3D.scale.copy(s); planeGroup3D.updateMatrixWorld(true);
        return Math.max(size.x, size.z);
    }
    function planeScaleFactor() {
        if (!realScale3D) return 0.06;
        const localLen = planeModelLocalLength();
        if (!(localLen > 0)) return 0.06;
        const isGiv = (typeof isGulfstreamFlight === 'function' && isGulfstreamFlight());
        const targetWorld = (isGiv ? PLANE_REAL_LEN_M.giv : PLANE_REAL_LEN_M.p3) * 20 / 111319;   // 20 units/deg, ~111.3 km/deg
        return targetWorld / localLen;
    }
    function applyPlaneScale() {
        if (typeof planeGroup3D === 'undefined' || !planeGroup3D) return;
        const f = planeScaleFactor();
        planeGroup3D.scale.set(f, f, f);
        // (the scene-level ground-track / heading arrows are scaled to match each frame in update3DFrame)
        // let the user dolly right up to a tiny real-size plane (a gentle floor keeps the enlarged view sane)
        if (typeof controls3D !== 'undefined' && controls3D) controls3D.minDistance = realScale3D ? 0.005 : 0.02;
        // A build/swap with real-scale on (incl. a refresh that rebuilds the scene) needs the camera
        // reframed once the plane is positioned; flag it for update3DFrame rather than dolly a plane
        // that may not be placed yet.
        if (realScale3D) _reframeRealScale = true;
    }
    // Frame the plane after a real-scale toggle: real-scale dollies in to ~2.5 plane-lengths so the
    // now-tiny airframe is visible immediately; turning it off restores the default framing distance.
    // Camera distance that frames the real-size plane to ~64% of the vertical view.
    function realScaleCamDistance() {
        const halfLen = Math.max(1e-5, planeModelLocalLength() * planeGroup3D.scale.x * 0.5);
        const fovR = (camera3D.fov || 45) * Math.PI / 180;
        return halfLen / Math.tan(fovR * 0.32);
    }
    // Apply and clear the pan/orbit momentum damping is still carrying, so a snap that follows is not
    // dragged back off the aircraft over the next few seconds by the tail of the gesture that left it.
    function settleControls3D() {
        const damp = controls3D.enableDamping;
        controls3D.enableDamping = false; controls3D.update(); controls3D.enableDamping = damp;
    }

    // Put the aircraft back under the orbit target, carrying the camera with it so the angle and
    // distance the user set are kept, and resume following.
    function recenter3DOnPlane() {
        if (typeof controls3D === 'undefined' || !controls3D || !camera3D || !planeGroup3D) return;
        settleControls3D();
        const p = planeGroup3D.position;
        camera3D.position.add(p.clone().sub(controls3D.target));
        followAircraft3D = true;
        controls3D.target.copy(p); controls3D.update();
        if (typeof updateFollowButton === 'function') updateFollowButton();
    }

    function dollyCameraForScale() {
        if (typeof controls3D === 'undefined' || !controls3D || typeof camera3D === 'undefined' || !camera3D) return;
        const dist = realScale3D ? realScaleCamDistance() : Math.hypot(CAM3D_HOME.x, CAM3D_HOME.y, CAM3D_HOME.z);
        const dir = camera3D.position.clone().sub(controls3D.target);
        if (dir.lengthSq() < 1e-12) dir.set(CAM3D_HOME.x, CAM3D_HOME.y, CAM3D_HOME.z);
        dir.setLength(dist);
        camera3D.position.copy(controls3D.target).add(dir);
        controls3D.update();
    }
    (function wireRealScale() {
        const el = document.getElementById('toggleRealScale');
        if (el) el.addEventListener('change', () => { realScale3D = el.checked; applyPlaneScale(); dollyCameraForScale(); });
    })();

    function get3DCoord(lon, lat, altMeters) {
        if (isNaN(lon) || isNaN(lat)) return new THREE.Vector3(0,0,0);
        const centerLon = (plotMinLon + plotMaxLon) / 2 || 0, centerLat = (plotMinLat + plotMaxLat) / 2 || 0, scaleMult = 20;
        // wrapLon (js/15-map-render.js) keeps dateline-crossing flights continuous here too;
        // safe because build3DScene only renders flight-adjacent features (never the far seam).
        // Altitude is exaggerated ~8x against the horizontal scale (20 units/deg = 0.181 units/km,
        // /690 = 1.45 units/km) so climbs read at a believable angle without the track gluing flat.
        const x = (wrapLon(lon) - centerLon) * scaleMult, z = -(lat - centerLat) * scaleMult, y = (altMeters || 0) / 690; return new THREE.Vector3(x, y, z);
    }

    // Altitude source for the 3D map's vertical dimension (track, plane, markers). Its OWN control
    // (#trackAltSelect, defaults to GPS), independent of the PFD's GPS->Press filter (#toggleGpsAlt),
    // which still only governs the PFD altitude tape / point analysis.
    function track3DAltMeters(d) {
        if (!d) return 0;
        const sel = document.getElementById('trackAltSelect');
        const useGps = !sel || sel.value !== 'press';   // default GPS
        return useGps ? (d.gpsAlt != null ? d.gpsAlt : (d.pAlt != null ? d.pAlt : 0))
                      : (d.pAlt != null ? d.pAlt : (d.gpsAlt != null ? d.gpsAlt : 0));
    }

    // 3D waypoints: each point-analysis marker gets a dotted plumb line from the sea surface up to
    // the flagged sample, a ground ring anchoring it, and a glowing beacon at altitude, so a mark
    // reads as a surveyed position in space rather than a floating dot.
    function sync3DMarkers() {
        if (!threeDInitialized) return;
        while (threeMarkersGroup.children.length > 0) {
            const c = threeMarkersGroup.children[0]; threeMarkersGroup.remove(c);
            if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose();
        }
        customMarkers.forEach(marker => {
            const d = filteredData[marker.idx];
            if (!d) return;
            const top = get3DCoord(d.lon, d.lat, track3DAltMeters(d));
            const col = new THREE.Color(marker.color);
            const line = new THREE.Line(
                new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(top.x, 0, top.z), top]),
                new THREE.LineDashedMaterial({ color: col, dashSize: 0.06, gapSize: 0.045, transparent: true, opacity: 0.9 }));
            line.computeLineDistances();
            threeMarkersGroup.add(line);
            const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.075, 24),
                new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.75 }));
            ring.rotation.x = -Math.PI / 2; ring.position.set(top.x, 0.012, top.z);
            threeMarkersGroup.add(ring);
            const bead = new THREE.Mesh(new THREE.OctahedronGeometry(0.018),
                new THREE.MeshPhongMaterial({ color: col, emissive: col, emissiveIntensity: 0.35 }));
            bead.position.copy(top); bead.userData = { dataPoint: d };
            threeMarkersGroup.add(bead);
        });
    }

    function isBoxInFlightBounds(bbox) {
        if (!bbox) return true;
        const expandDeg = 15, viewMinLon = plotMinLon - expandDeg, viewMaxLon = plotMaxLon + expandDeg, viewMinLat = plotMinLat - expandDeg, viewMaxLat = plotMaxLat + expandDeg;
        if (bbox[1] > viewMaxLat || bbox[3] < viewMinLat) return false;
        // Also test the bbox shifted 360 degrees each way: a dateline-centered flight's plot window sits outside
        // [-180,180], where every raw feature bbox would otherwise miss it.
        return [0, -360, 360].some(s => !(bbox[0] + s > viewMaxLon || bbox[2] + s < viewMinLon));
    }

    // A small text sprite for a country name (white with a dark outline so it reads on any terrain).
    // The label keeps a constant on-screen size in animate3D by scaling with its camera distance.
    function countryLabelSprite(name) {
        const cv = document.createElement('canvas');
        let c = cv.getContext('2d');
        c.font = 'bold 40px sans-serif';
        const w = Math.min(560, Math.ceil(c.measureText(name).width) + 30);
        cv.width = w; cv.height = 58;
        c = cv.getContext('2d');
        c.font = 'bold 40px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.lineWidth = 7; c.strokeStyle = 'rgba(5,12,20,0.92)'; c.strokeText(name, w / 2, 30);
        c.fillStyle = '#eef4fb'; c.fillText(name, w / 2, 30);
        const tex = new THREE.CanvasTexture(cv); tex.minFilter = THREE.LinearFilter;
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
        const spr = new THREE.Sprite(mat); spr.renderOrder = 5; spr.visible = false;
        return { sprite: spr, mat, aspect: w / 58, pts: [] };
    }

    // a city name lying flat on the 3D ground: a small dot on the city with the name beside it in muted
    // slate, at a fixed size on the ground (CITY_LABEL_H world units tall, about 2.8 km), so it reads as
    // part of the map, flat under the track. built flat with the dot at the mesh's origin;
    // animate3D only turns it about the vertical so the text reads upright from the camera.
    const CITY_LABEL_H = 0.5;
    function cityLabelMesh(name) {
        const h = 48, fs = 30, dotX = 10, textX = 24;
        const font = '600 ' + fs + "px 'Nunito Sans', sans-serif";
        const cv = document.createElement('canvas');
        let c = cv.getContext('2d');
        c.font = font;
        const w = Math.ceil(c.measureText(name).width) + textX + 8;
        cv.width = w; cv.height = h;
        c = cv.getContext('2d');
        c.font = font; c.textBaseline = 'middle'; c.lineJoin = 'round';
        c.beginPath(); c.arc(dotX, h / 2, 5, 0, 2 * Math.PI); c.fillStyle = 'rgba(71,85,105,0.85)'; c.fill();
        c.lineWidth = 5; c.strokeStyle = 'rgba(255,255,255,0.6)'; c.strokeText(name, textX, h / 2);
        c.fillStyle = 'rgba(51,65,85,0.85)'; c.fillText(name, textX, h / 2);
        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = (renderer3D && renderer3D.capabilities) ? renderer3D.capabilities.getMaxAnisotropy() : 1;
        tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
        const W = CITY_LABEL_H * w / h;
        const geo = new THREE.PlaneGeometry(W, CITY_LABEL_H);
        geo.translate(W / 2 - dotX / w * W, 0, 0);   // the dot, not the label's middle, at the origin
        geo.rotateX(-Math.PI / 2);                    // flat on the ground, text running east, top to the north
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
        const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = 1; mesh.visible = false;
        return { mesh, mat };
    }

    // The 3D scene's void behind the map, a pale blue-gray that matches the basemap.
    function scene3DBgColor() {
        return 0xdfe6ec;
    }

    // A state name on the basemap. A mesh, not a sprite, so animate3D can lay it onto the map from
    // straight above and stand it up as the camera drops. Built one world unit tall whatever the
    // name's length, and scaled there by camera distance, the camera ranging from 0.7 units off the
    // aircraft to hundreds across a state.
    function stateLabelMesh(name) {
        const cv = document.createElement('canvas');
        let c = cv.getContext('2d');
        c.font = 'bold 44px sans-serif';
        const w = Math.ceil(c.measureText(name).width) + 40;
        cv.width = w; cv.height = 72;
        c = cv.getContext('2d');
        c.font = 'bold 44px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.lineWidth = 8; c.strokeStyle = 'rgba(5,12,20,0.92)'; c.strokeText(name, w / 2, 38);
        c.fillStyle = '#eef4fb'; c.fillText(name, w / 2, 38);
        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = (renderer3D && renderer3D.capabilities) ? renderer3D.capabilities.getMaxAnisotropy() : 1;
        tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
        // Left standing in its own XY plane, facing +Z. animate3D lays it down or stands it up each
        // frame against the camera, so baking a ground rotation in here would fight that.
        const geo = new THREE.PlaneGeometry(w / 72, 1);   // unit height, so scale is length-independent
        const mesh = new THREE.Mesh(geo, mat);
        // Draws after the country labels (renderOrder 5), so where a neighbouring country's name
        // reaches across a border the state name still reads.
        mesh.renderOrder = 6; mesh.visible = false;
        return { mesh, mat };
    }

    // Degrees from (lat, lon) to a [minLon, minLat, maxLon, maxLat] box, 0 anywhere inside it.
    function bboxDistDeg(b, lat, lon) {
        const dx = Math.max(b[0] - lon, 0, lon - b[2]);
        const dy = Math.max(b[1] - lat, 0, lat - b[3]);
        return Math.hypot(dx, dy);
    }

    // how far offshore a state still names the ground beneath. These flights are over water for most
    // of a mission, so an inside-only test would leave the state nameless exactly when the question
    // is being asked, and hand the frame to the country label instead.
    const STATE_NEAR_DEG = 2.5;

    // _stateLabels index for the US state at (lat, lon): the one holding it, else the nearest within
    // STATE_NEAR_DEG, else -1. The last match is tested first, since a flight stays over one state for
    // minutes at a time; the rest reject on bbox. Crossings count across every ring, so holes and each
    // part of a multi-part state fall out even-odd.
    function stateIndexAt(lat, lon) {
        const hit = i => {
            const s = _stateLabels[i], b = s.bbox;
            if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
            let inside = false;
            for (let k = 0; k < s.rings.length; k++) if (pointInPolygon(s.rings[k], lat, lon)) inside = !inside;
            return inside;
        };
        if (_stateLabelIdx >= 0 && _stateLabelIdx < _stateLabels.length && hit(_stateLabelIdx)) return _stateLabelIdx;
        for (let i = 0; i < _stateLabels.length; i++) if (i !== _stateLabelIdx && hit(i)) return i;
        let near = -1, best = STATE_NEAR_DEG;
        for (let i = 0; i < _stateLabels.length; i++) {
            const d = bboxDistDeg(_stateLabels[i].bbox, lat, lon);
            if (d < best) { best = d; near = i; }
        }
        return near;
    }

    function build3DScene() {
        if (!threeDInitialized) init3D();
        // a newly loaded flight may be the other airframe; no-ops when the right model is up
        if (typeof setPlaneModel3D === 'function') setPlaneModel3D();
        while(threeMapGroup.children.length > 0) threeMapGroup.remove(threeMapGroup.children[0]);
        _borderLines = [];
        // country and state labels live on the scene (not threeMapGroup), so drop the previous set here.
        _countryLabels.forEach(cl => { if (cl.sprite.parent) cl.sprite.parent.remove(cl.sprite); if (cl.mat.map) cl.mat.map.dispose(); cl.mat.dispose(); });
        _countryLabels = [];
        _cityLabels.forEach(cl => { if (cl.mesh.parent) cl.mesh.parent.remove(cl.mesh); cl.mesh.geometry.dispose(); if (cl.mat.map) cl.mat.map.dispose(); cl.mat.dispose(); });
        _cityLabels = [];
        _stateLabels.forEach(sl => { if (sl.mesh.parent) sl.mesh.parent.remove(sl.mesh); sl.mesh.geometry.dispose(); if (sl.mat.map) sl.mat.map.dispose(); sl.mat.dispose(); });
        _stateLabels = []; _stateLabelIdx = -1;
        // These live in threeMapGroup, drained above, so only the tracking arrays need clearing.
        _stormSyms = []; _stormStrips = [];
        const landMat = new THREE.MeshBasicMaterial({ color: 0xe4ebdd, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        // coastlines carry, internal (state) borders are fainter, so countries read against the terrain
        // shading. Both take the 2D basemap's line colours, since the light water needs dark
        // lines to show at all. depthWrite off keeps them from occluding the streaks and each other.
        const coastMat = new THREE.LineBasicMaterial({ color: 0x5e6f7c, transparent: true, opacity: 0.9, depthWrite: false });
        const stateMat = new THREE.LineBasicMaterial({ color: 0x94a3b0, transparent: true, opacity: 0.55, depthWrite: false });
        // when the bundled terrain grid (js/07c-terrain.js) is loaded, coastlines and borders drape onto
        // the terrain surface at their sampled elevation and the flat land fill is skipped. c is GeoJSON
        // [lon, lat], so terrainSurfaceMeters takes (c[1], c[0]). It reads the drawn surface, not the
        // raw ground, or a coastline sampling to a water cell would end up under the sea.
        const hasTerrain = typeof isTerrainLoaded === 'function' && isTerrainLoaded();
        // both prime terrainSurfaceMeters, and the drape below is its first reader
        if (typeof refreshTerrainPins === 'function') refreshTerrainPins();
        if (typeof refreshTerrainMask === 'function') refreshTerrainMask();
        const borderAlt = c => hasTerrain ? terrainSurfaceMeters(c[1], c[0]) + 90 : 5;
        const processPolygon = (poly, isState) => {
            const shape = new THREE.Shape();
            poly.forEach((ring, ringIdx) => {
                const pts = []; let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity;
                ring.forEach(c => { const p = get3DCoord(c[0], c[1], borderAlt(c)); pts.push(p); if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x; if (p.z < minz) minz = p.z; if (p.z > maxz) maxz = p.z; });
                const mat = (isState ? stateMat : coastMat).clone();   // per-line so update3DFrame can fade each by distance
                const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat); line.renderOrder = 1; threeMapGroup.add(line);
                _borderLines.push({ line, mat, box: [minx, maxx, minz, maxz], base: isState ? 0.55 : 0.9 });
                if (!isState && !hasTerrain) {
                    if (ringIdx === 0) { ring.forEach((c, i) => { const pt = get3DCoord(c[0], c[1], 0); if (i === 0) shape.moveTo(pt.x, -pt.z); else shape.lineTo(pt.x, -pt.z); }); }
                    else { const hole = new THREE.Path(); ring.forEach((c, i) => { const pt = get3DCoord(c[0], c[1], 0); if (i === 0) hole.moveTo(pt.x, -pt.z); else hole.lineTo(pt.x, -pt.z); }); shape.holes.push(hole); }
                }
            });
            if (!isState && !hasTerrain) { const shapeGeom = new THREE.ShapeGeometry(shape); shapeGeom.rotateX(-Math.PI / 2); shapeGeom.translate(0, 5 / 200, 0); threeMapGroup.add(new THREE.Mesh(shapeGeom, landMat)); }
        };
        mapFeatures.forEach(feature => {
            if (!isBoxInFlightBounds(feature.properties.bbox)) return; 
            const geom = feature.geometry; if (!geom) return;
            const isState = feature.properties && feature.properties.isState === true;
            if (geom.type === 'Polygon') processPolygon(geom.coordinates, isState); else if (geom.type === 'MultiPolygon') geom.coordinates.forEach(poly => processPolygon(poly, isState));
            // one small name label per country (not states); positioned at the nearest coastline point to
            // the plane each frame (animate3D) and only shown while that coastline is in range.
            if (!isState && scene3D && feature.properties && feature.properties.NAME) {
                const polys = geom.type === 'Polygon' ? [geom.coordinates] : (geom.type === 'MultiPolygon' ? geom.coordinates : []);
                const all = []; polys.forEach(poly => poly.forEach(ring => ring.forEach(cc => all.push(cc))));
                if (all.length) {
                    const step = Math.max(1, Math.floor(all.length / 40));
                    const lbl = countryLabelSprite(feature.properties.NAME);
                    lbl.isUSA = feature.properties.NAME === 'United States of America';
                    for (let k = 0; k < all.length; k += step) { const cc = all[k]; lbl.pts.push(get3DCoord(cc[0], cc[1], borderAlt(cc))); }
                    scene3D.add(lbl.sprite); _countryLabels.push(lbl);
                }
            }
            // one flat name label per US state, laid on the basemap at the state's own centre and shown
            // only for the state under the plane (animate3D), which is what names it on a look straight
            // down. us-states.json carries the name lowercase, unlike the countries file's NAME.
            if (isState && scene3D && feature.properties && feature.properties.name) {
                const polys = geom.type === 'Polygon' ? [geom.coordinates] : (geom.type === 'MultiPolygon' ? geom.coordinates : []);
                // pointInPolygon (js/04-geo-measure.js) reads {lat, lon}, so convert the rings once here
                // rather than per test.
                const rings = [];
                polys.forEach(poly => poly.forEach(ring => rings.push(ring.map(cc => ({ lon: cc[0], lat: cc[1] })))));
                const bbox = feature.properties.bbox;
                if (rings.length && bbox) {
                    // anchor on the largest ring's average vertex, which is inside the landmass for
                    // shapes whose bbox centre does not (a bay, a lake, a second peninsula).
                    let big = rings[0];
                    rings.forEach(r => { if (r.length > big.length) big = r; });
                    let sx = 0, sy = 0;
                    big.forEach(p => { sx += p.lon; sy += p.lat; });
                    const cLon = sx / big.length, cLat = sy / big.length;
                    const lbl = stateLabelMesh(feature.properties.name);
                    // Elevation is sampled at the centroid alone while the name spans much further,
                    // so it clears the ground by more than the borders do, which the standing-up lift
                    // in animate3D then builds on.
                    const at = get3DCoord(cLon, cLat, borderAlt([cLon, cLat]) + 220);
                    lbl.mesh.position.copy(at);
                    lbl.at = at; lbl.rings = rings; lbl.bbox = bbox;
                    scene3D.add(lbl.mesh); _stateLabels.push(lbl);
                }
            }
        });
        // city names (data/cities.json, the 2D map's set) inside the terrain's box, each on the drawn
        // ground; animate3D shows the ones near the plane
        const cityBox = typeof terrainExtent === 'function' ? terrainExtent() : null;
        if (scene3D && typeof cities !== 'undefined') cities.forEach(cty => {
            if (cityBox && (cty.lon < cityBox.lon0 || cty.lon > cityBox.lon1 || cty.lat < cityBox.lat0 || cty.lat > cityBox.lat1)) return;
            const lbl = cityLabelMesh(cty.name);
            lbl.at = get3DCoord(cty.lon, cty.lat, borderAlt([cty.lon, cty.lat]) + 60);
            lbl.big = cty.big;
            lbl.mesh.position.copy(lbl.at);
            scene3D.add(lbl.mesh); _cityLabels.push(lbl);
        });
        // relief-shaded terrain surface from the bundled ETOPO grid (js/07c-terrain.js), so land is
        // drawn at real height. null until the grid loads, while the flat coastline map above renders.
        _stormGround = null;
        if (typeof buildTerrainMesh3D === 'function') {
            const terrainMesh = buildTerrainMesh3D();
            if (terrainMesh) {
                threeMapGroup.add(terrainMesh);
                const pos = terrainMesh.children[0].geometry.attributes.position;
                _stormGround = { pos, n: Math.round(Math.sqrt(pos.count)) };
            }
        }
        if(filteredData.length > 0) {
            // densify each 1 Hz segment with the same uniform catmull-rom the plane center follows
            // (getInterpolatedRow), so the 3D track curves through turns and climbs like the plane.
            // built once per flight, so the extra vertices are cheap. colors lerp across each segment.
            const pathPts = []; const colors = [];
            const n = filteredData.length, K = 6;   // sub-samples per 1 Hz segment
            const coordAt = j => { const d = filteredData[j < 0 ? 0 : (j > n - 1 ? n - 1 : j)]; return get3DCoord(d.lon, d.lat, track3DAltMeters(d)); };
            const cr = (a, b, c, d, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3); };
            for (let i = 0; i < n; i++) {
                const P0 = coordAt(i - 1), P1 = coordAt(i), P2 = coordAt(i + 1), P3 = coordAt(i + 2);
                const c1 = getPathColorRGB(filteredData[i], i);
                const c2 = getPathColorRGB(filteredData[Math.min(i + 1, n - 1)], Math.min(i + 1, n - 1));
                const steps = (i < n - 1) ? K : 1;   // last point drawn once (no trailing segment)
                for (let s = 0; s < steps; s++) {
                    const t = s / K;
                    pathPts.push(new THREE.Vector3(cr(P0.x, P1.x, P2.x, P3.x, t), cr(P0.y, P1.y, P2.y, P3.y, t), cr(P0.z, P1.z, P2.z, P3.z, t)));
                    colors.push(c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t, c1[2] + (c2[2] - c1[2]) * t);
                }
            }
            threeMapGroup.add(flightTrackLine3D(pathPts, colors));
        }
        // Storm best-track overlay (js/12b-recon-archive.js), same points as the 2D layer, laid
        // just above the ground (stormRowY, stormSymbolY) since it spans the storm's whole life, not the
        // flight's altitude profile.
        stormNowDisc3D = null; stormNowArms3D = null; stormNowRing3D = null;
        if (showStormTrack && stormTrackPoints.length > 1) {
            const stormPts = [];
            stormTrackPoints.forEach(p => { const c = get3DCoord(p.lon, p.lat, 0); c.y = STORM_LAYER_Y + Math.max(0, drawnGroundY(c.x, c.z)); stormPts.push(c); });
            // flat dashed ribbon laid over the sea and the ground, intensity-colored like the 2D layer. Each
            // fix-to-fix leg (shortened to leave the gap) is two strips, one per end fix, so a leg
            // that crosses a category boundary carries both colors and changes at its midpoint.
            // Ribbon and symbols are built at unit width and scaled by camera distance each frame
            // (animate3D), so a storm reads the same whether its track runs 3 degrees or 40, and at
            // any zoom.
            for (let i = 0; i < stormPts.length - 1; i++) {
                const a = stormPts[i], b = stormPts[i + 1];
                const dx = b.x - a.x, dz = b.z - a.z;
                const full = Math.hypot(dx, dz);
                const legLen = full * 0.72;
                if (legLen < 0.01) continue;
                const yaw = Math.atan2(dx, dz);
                const ux = dx / full, uz = dz / full;   // unit along the leg, matching the strip's +z
                const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
                const segs = Math.max(6, Math.ceil(legLen / 2 / STORM_ROW_STEP));
                for (let h = 0; h < 2; h++) {
                    const geo = new THREE.PlaneGeometry(1, legLen / 2, 1, segs);
                    geo.rotateX(-Math.PI / 2);   // lay the strip flat; its length axis runs along z
                    const strip = new THREE.Mesh(geo,
                        new THREE.MeshBasicMaterial({ color: new THREE.Color(stormWindColor(stormTrackPoints[i + h].windKt)), transparent: true, opacity: STORM_RIBBON_OPACITY, side: THREE.DoubleSide, depthWrite: false }));
                    const off = (h ? 0.25 : -0.25) * legLen;   // the half nearer the fix it is colored by
                    strip.position.set(mx + ux * off, 0, mz + uz * off);   // the rows carry the height (animate3D)
                    strip.rotation.y = yaw;
                    strip.renderOrder = 1;   // symbols draw after the ribbon, whatever the camera angle
                    threeMapGroup.add(strip);
                    strip.frustumCulled = false;   // the width is rewritten each frame, past the built bounds
                    const rows = [];
                    for (let r = 0; r <= segs; r++) {
                        const z = geo.attributes.position.getZ(r * 2), px = strip.position.x + ux * z, pz = strip.position.z + uz * z;
                        rows.push(new THREE.Vector3(px, STORM_LAYER_Y + Math.max(0, drawnGroundY(px, pz)), pz));
                    }
                    _stormStrips.push({ mesh: strip, rows, ax: uz, az: -ux });
                }
            }
            // flat cyclone symbol at each fix with its category printed on it
            stormTrackPoints.forEach((p, i) => {
                const col3 = new THREE.Color(stormWindColor(p.windKt));
                // Arms on their own quad under the disc so they scale with the camera like the disc.
                // Static at each fix; the moving estimated-center marker is the one that spins. Below
                // tropical-storm strength there are none.
                if (p.windKt >= 34) {
                    const armGeo = new THREE.PlaneGeometry(1, 1);
                    armGeo.rotateX(-Math.PI / 2);
                    const arms = new THREE.Mesh(armGeo,
                        new THREE.MeshBasicMaterial({ map: stormArmsTex(), color: col3, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
                    arms.position.copy(stormPts[i]);
                    arms.renderOrder = 2;
                    threeMapGroup.add(arms);
                    _stormSyms.push({ mesh: arms, at: arms.position.clone() });
                }
                const geo = new THREE.PlaneGeometry(1, 1);
                geo.rotateX(-Math.PI / 2);
                const sym = new THREE.Mesh(geo,
                    new THREE.MeshBasicMaterial({ map: stormSymbolTex(stormCatLabel(p.windKt)), color: col3, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
                sym.position.copy(stormPts[i]);
                sym.renderOrder = 3;
                threeMapGroup.add(sym);
                _stormSyms.push({ mesh: sym, at: sym.position.clone() });
            });
            // Estimated-current-center marker: one cyclone symbol (disc + spiral arms) moved along
            // the track to the playback time each frame and spun cyclonically (animate3D). Built
            // once, hidden until placed; drawn above the static fixes (arms 3.5, disc 4, ring 5) so it reads
            // as the live element. Color and category are set per frame from the interpolated wind.
            const nowArmGeo = new THREE.PlaneGeometry(1, 1); nowArmGeo.rotateX(-Math.PI / 2);
            stormNowArms3D = new THREE.Mesh(nowArmGeo, new THREE.MeshBasicMaterial({ map: stormArmsTex(), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
            stormNowArms3D.renderOrder = 3.5; stormNowArms3D.visible = false; threeMapGroup.add(stormNowArms3D);
            const nowDiscGeo = new THREE.PlaneGeometry(1, 1); nowDiscGeo.rotateX(-Math.PI / 2);
            stormNowDisc3D = new THREE.Mesh(nowDiscGeo, new THREE.MeshBasicMaterial({ map: stormSymbolTex(' '), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
            stormNowDisc3D.renderOrder = 4; stormNowDisc3D.visible = false; threeMapGroup.add(stormNowDisc3D);
            const nowRingGeo = new THREE.PlaneGeometry(1, 1); nowRingGeo.rotateX(-Math.PI / 2);
            stormNowRing3D = new THREE.Mesh(nowRingGeo, new THREE.MeshBasicMaterial({ map: stormRingTex(), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
            stormNowRing3D.renderOrder = 5; stormNowRing3D.visible = false; threeMapGroup.add(stormNowRing3D);
            _stormNowLabel = ' ';
        }
        sync3DMarkers();
    }

    function update3DFrame(idx, visualRow) {
        if (!threeDInitialized || !filteredData[idx]) return;
        const d = visualRow || filteredData[idx];
        const pos = get3DCoord(d.lon, d.lat, track3DAltMeters(d));
        planeGroup3D.position.copy(pos);
        // fade coastline/border lines by the plane's distance to each, so only nearby ones show.
        if (_borderLines.length) {
            const px = pos.x, pz = pos.z, R0 = 26, R1 = 74;   // full within R0 units (~1.3deg), gone by R1
            for (let i = 0; i < _borderLines.length; i++) {
                const b = _borderLines[i], bx = b.box;
                const dx = Math.max(bx[0] - px, 0, px - bx[1]), dz = Math.max(bx[2] - pz, 0, pz - bx[3]);
                const dist = Math.hypot(dx, dz);
                const f = dist <= R0 ? 1 : dist >= R1 ? 0 : (R1 - dist) / (R1 - R0);
                b.mat.opacity = b.base * f; b.line.visible = f > 0.01;
            }
        }
        let t_pitch = d.pitch ?? 0, t_th = d.th ?? 0, t_roll = d.roll ?? 0, t_track = d.gTrack ?? 0;
        planeGroup3D.rotation.set(THREE.MathUtils.degToRad(t_pitch), THREE.MathUtils.degToRad(-t_th), THREE.MathUtils.degToRad(-t_roll), 'YXZ');
        // Size both scene-level arrows to the plane's current scale so they stay proportional in
        // real-scale mode (done here every frame so it holds regardless of arrow/plane build order).
        const arrowF = planeGroup3D.scale.x / 0.06;
        trackArrow3D.scale.setScalar(0.12 * arrowF);
        if (headingArrow3D) headingArrow3D.scale.setScalar(0.10 * arrowF);
        trackArrow3D.position.copy(pos); trackArrow3D.rotation.set(0, THREE.MathUtils.degToRad(-t_track), 0);
        // True-heading arrow: same scene-level convention as the ground-track arrow (world position,
        // Y-only rotation, not banked/pitched with the airframe), so it reads as a clean compass pointer.
        // It fades in only as heading diverges from ground track (hidden below 3 deg of drift, full by 8)
        // so a no-drift leg shows a single arrow instead of two overlapping, z-fighting ones.
        if (headingArrow3D) {
            headingArrow3D.position.copy(pos); headingArrow3D.rotation.set(0, THREE.MathUtils.degToRad(-t_th), 0);
            const drift = Math.abs(((t_track - t_th + 540) % 360) - 180);
            const op = Math.max(0, Math.min(1, (drift - 3) / 5));
            headingArrow3D.visible = op > 0.02;
            const hmat = headingArrow3D.children[0].material;
            hmat.transparent = true; hmat.opacity = op;
        }
        // Carry the camera along by the same delta as the target, so following holds the user's
        // viewing angle and distance. A pan clears followAircraft3D, which fixes the view in place and leaves
        // the plane free to fly out of it until the recenter button puts it back.
        if (followAircraft3D) {
            camera3D.position.x += (pos.x - controls3D.target.x); camera3D.position.y += (pos.y - controls3D.target.y); camera3D.position.z += (pos.z - controls3D.target.z);
            controls3D.target.copy(pos);
        }
        controls3D.update();
        if (_reframeRealScale) { _reframeRealScale = false; dollyCameraForScale(); }   // frame the plane after a real-scale build/refresh
        attitudeHud.innerHTML = `PITCH: ${t_pitch.toFixed(1)}°<br>ROLL: ${t_roll.toFixed(1)}°<br>HDG: ${t_th.toFixed(1)}°<br>TRK: ${t_track.toFixed(1)}°`;
    }

    // Real fullscreen is page-level ONLY. The panel ⛶ buttons "fake" fullscreen instead: pin the
    // panel over the whole viewport (.fake-fs, styled like :fullscreen via :is()) and take the page
    // fullscreen too if it isn't already, so panel/page switches are a single click.
    const refreshAfterViewChange = () => setTimeout(() => { resizeCanvasLayout(); if (filteredData.length > 0) { if (trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); if (document.getElementById('togglePfd').checked) renderPFD(filteredData[currentIdx]); } }, 100);
    const setFakePanel = (panel) => {
        // A floating panel's inline rect would beat .fake-fs's inset:0; the float manager
        // suspends it for the pin and restores it on release (js/11c-float-panels.js).
        if (typeof floatPanelsOnPinChange === 'function') floatPanelsOnPinChange(panel);
        mapPanel.classList.toggle('fake-fs', panel === mapPanel);
        videoPanel.classList.toggle('fake-fs', panel === videoPanel);
        // the menu bar's app controls (help, report, fullscreen) hide while a panel is pinned;
        // the panel's own header buttons and esc still work.
        const topRight = document.getElementById('topRightControls');
        if (topRight) topRight.style.display = panel ? 'none' : '';
        refreshAfterViewChange();
    };
    fullscreenBtn.addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen();
        else document.documentElement.requestFullscreen().catch(err => { });
    });
    const togglePanelFullscreen = (panel) => {
        if (panel.classList.contains('fake-fs')) { setFakePanel(null); return; }
        // a floating player docks back into the media bar first, so the pin and its release only
        // ever run on the docked layout (floatDock is a no-op for a docked panel).
        if (typeof floatDock === 'function') floatDock(panel.id);
        if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(err => { });
        setFakePanel(panel);
    };
    fullscreenMapBtn.addEventListener('click', () => togglePanelFullscreen(mapPanel));
    fullscreenVideoBtn.addEventListener('click', () => togglePanelFullscreen(videoPanel));

    document.addEventListener('fullscreenchange', () => {
        fullscreenBtn.innerText = !document.fullscreenElement ? "⛶ Fullscreen" : "⛶ Exit Fullscreen";
        // Leaving real fullscreen (Esc or the main button) unpins any fake-fullscreened panel too.
        if (!document.fullscreenElement) setFakePanel(null);
        else refreshAfterViewChange();
    });

    trackerModeSelect.addEventListener('change', (e) => {
        const measureBtn = document.getElementById('measureBtn');
        const clearMeasureBtn = document.getElementById('clearMeasureBtn');
        const satSelect = document.getElementById('satelliteSelect');
        const satBandSelect = document.getElementById('satBandSelect');

        // Keep the early-boot FOUC guard (index.html <head>) in sync with the live mode: its CSS
        // hides the measure cluster and greys the satellite picker in 3D, and clearing an inline
        // display cannot override a class rule.
        document.documentElement.classList.toggle('pref-tracker-3d', e.target.value === '3d');
        if (typeof syncSatTab3D === 'function') syncSatTab3D();

        if (e.target.value === '3d') {
            canvas.style.display = 'none'; threeDContainer.style.display = 'block';
            if (isMeasuring) stopMeasuringState();
            document.getElementById('measureCluster').style.display = 'none';

            if (satSelect) satSelect.style.display = 'none';
            if (satBandSelect) satBandSelect.style.display = 'none';
            if (typeof closeSatPicker === 'function') closeSatPicker();   // popover has no place in 3d mode
            syncSatSplit();
            buildSatDayStepper();

            setTimeout(() => {
                resizeCanvasLayout();
                // Rebuild on every entry, not only the first. The scene bakes its layers in, while 2D
                // reads them live on each repaint, so anything that arrived while 3D was away (a storm
                // best-track, a new flight) is only in the scene once it is rebuilt.
                // build3DScene calls init3D itself when the scene does not exist yet.
                if (filteredData.length > 0) { build3DScene(); updateVisualComponents(currentIdx); }
                // real-scale was likely toggled while in 2D, where the camera couldn't dolly; frame the
                // now-tiny plane on entering 3D so it isn't a distant speck.
                if (realScale3D) dollyCameraForScale();
            }, 50);
        } else {
            canvas.style.display = 'block'; threeDContainer.style.display = 'none';
            document.getElementById('measureCluster').style.display = 'flex';
            measureBtn.style.display = 'inline-block';
            updateMeasureUI();

            if (satSelect) satSelect.style.display = '';
            if (satBandSelect && satSelect.value !== 'none') satBandSelect.style.display = '';
            syncSatSplit();
            buildSatDayStepper();

            setTimeout(() => { resizeCanvasLayout(); if (filteredData.length > 0) { updateVisualComponents(currentIdx); } }, 50);
        }
        if (typeof updateFollowButton === 'function') updateFollowButton();
        if (typeof updateSatColorLegend === 'function') updateSatColorLegend();   // hide in 3d, show in 2d
        if (typeof refreshSatImageTimeNote === 'function') refreshSatImageTimeNote();    // same: the overlay only exists in 2d
    });

    document.getElementById('satelliteSelect').addEventListener('change', () => {
        updateBandOptions();
        satImageLoaded = false; lastSatFetchTime = ''; bgNeedsUpdate = true; resetSatPreload();
        satLoadedInfo = null; satImageBox = null;
        if (typeof refreshSatImageTimeNote === 'function') refreshSatImageTimeNote();
        satDayOffset = 0;
        buildSatDayStepper();
        if (filteredData.length > 0 && trackerModeSelect.value === '2d') {
            // Drop the auto pass for the satellite being left: its tiles are for imagery that is off
            // screen, and maybeAutoPrecacheSatellite below returns early while any pass holds
            // batchCaching, so the satellite now displayed would never build. This runs first to
            // clear that guard. The Pre-Cache modal's pass survives, since it caches the satellite it
            // was told to, independently of what the map shows.
            if (batchCacheIsAuto) cancelSatCachePass('Stopped');
            // Archive-GOES layers reset satBandSelect to a blank placeholder, so fetchSatelliteImage/
            // maybeAutoPrecacheSatellite no-op until a product is picked. Polar (MODIS/VIIRS) layers
            // have no placeholder and fetch their daily image immediately.
            fetchSatelliteImage(filteredData[currentIdx].absSeconds);
            maybeAutoPrecacheSatellite();
            renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
        }
        if (typeof refreshSatPicker === 'function') refreshSatPicker();
        if (typeof updateSatColorLegend === 'function') updateSatColorLegend();
    });

    document.getElementById('satBandSelect').addEventListener('change', () => {
        satImageLoaded = false; lastSatFetchTime = ''; bgNeedsUpdate = true; resetSatPreload();
        if (typeof cancelStaleSatFetches === 'function') cancelStaleSatFetches();
        if (filteredData.length > 0 && trackerModeSelect.value === '2d') {
            // Same handoff as the satellite change above: the auto pass for the product being left is
            // abandoned so the newly picked one can build.
            if (batchCacheIsAuto) cancelSatCachePass('Stopped');
            // Archived (recon-api) satellites stream a tile per 10-min scan from the API, which can
            // pause playback, so picking a bbox-capable product auto-builds its whole timeframe up
            // front (maybeAutoPrecacheSatellite) instead of trickling in during playback. A full-disk-
            // only composite (sandwich/geocolor) skips that and just streams per-frame like a polar layer.
            fetchSatelliteImage(filteredData[currentIdx].absSeconds);
            maybeAutoPrecacheSatellite();
            renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
        }
        if (typeof refreshSatPicker === 'function') refreshSatPicker();
        if (typeof updateSatColorLegend === 'function') updateSatColorLegend();
    });

    // combined satellite and product picker popover.
    // a single button opens a popover: pick a satellite, its products appear right under it to pick
    // consecutively. it reads and writes the two hidden native selects (satelliteSelect, satBandSelect)
    // and fires their 'change' events, so the whole satellite engine (fetch, day stepper, caching,
    // coverage and scan time labels) keeps working unchanged. satPickerExpanded is the layer whose
    // product list is currently open in the panel.
    let satPickerExpanded = null;

    // the last satellite and product shown for this flight, for the Satellite tab's checkbox
    var satLastPick = null;
    function satForgetPick() { satLastPick = null; }

    // the header button is the umbrella "Overlays" trigger, so its label stays fixed; the accent
    // (sat-on) signals that a layer it controls is drawing: the satellite, or the radar (picked TDR
    // layers, js/07d-tdr.js).
    function updateSatPickerButton() {
        const sat = document.getElementById('satelliteSelect');
        const btn = document.getElementById('satPickerBtn');
        const lbl = document.getElementById('satPickerBtnLabel');
        if (!sat || !btn || !lbl) return;
        lbl.textContent = 'Overlays';
        const on = sat.value !== 'none' || (typeof tdrSelectedKm !== 'undefined' && tdrSelectedKm.size > 0);
        btn.classList.toggle('sat-on', on);
        // the Satellite tab's checkbox shows whether imagery is picked, and the picked product is kept so
        // checking the box again brings it back
        const band = document.getElementById('satBandSelect');
        const satOn = sat.value !== 'none' && !!(band && band.value);
        if (satOn) satLastPick = { sat: sat.value, band: band.value };
        const satCb = document.getElementById('toggleSat'); if (satCb) satCb.checked = satOn;
        // nothing on the map shows WHEN the satellite tile under the track was taken, and it is never
        // the playback moment: archive GOES is bucketed to the scan cadence, and a polar pass is one
        // overpass held across the whole flight. satImageTimeNote (js/02-satellite.js) puts that on
        // this button's hover text, appended to its own description rather than replacing it.
        if (!btn.dataset.defaultTitle) btn.dataset.defaultTitle = btn.title;
        const note = (typeof satImageTimeNote === 'function') ? satImageTimeNote() : null;
        btn.title = note ? btn.dataset.defaultTitle + '\n\nImagery shown: ' + note : btn.dataset.defaultTitle;
    }

    function renderSatPickerPanel() {
        const list = document.getElementById('satPickerList');
        const sat = document.getElementById('satelliteSelect');
        const band = document.getElementById('satBandSelect');
        if (!list || !sat) return;
        const activeSat = sat.value, activeBand = band ? band.value : '';
        let html = '';
        // Heading wherever the list crosses between the two kinds of satellite (GIBS_LAYERS is
        // ordered geostationary-first). They behave very differently, so the split is worth calling
        // out: GOES scans continuously, a polar orbiter gives one usable pass per day.
        let lastKind = null;
        for (const opt of sat.options) {
            if (opt.value === 'none') continue;
            const def = (typeof GIBS_LAYERS !== 'undefined') ? GIBS_LAYERS.find(d => d.value === opt.value) : null;
            const kind = (def && (def.isGoes || def.isReconApi)) ? 'geo' : 'polar';
            if (kind !== lastKind) {
                html += `<div class="sat-pick-group sat-pick-group-top">`
                     +  (kind === 'geo' ? 'Geostationary &middot; continuous 10-min scans'
                                        : 'Polar orbiters &middot; one pass per day')
                     +  `</div>`;
                lastKind = kind;
            }
            const expanded = satPickerExpanded === opt.value && !opt.disabled;
            const isActive = activeSat === opt.value;
            // a disabled layer's reason (API offline, out of view) shows once, as its tag, so the name
            // never gets cut short by a repeated reason
            let satName = opt.textContent, satTag = 'unavailable';
            if (opt.disabled) {
                if (/ \(API Offline\)$/.test(satName)) { satName = satName.replace(/ \(API Offline\)$/, ''); satTag = 'API offline'; }
                else if (/, out of view$/.test(satName)) { satName = satName.replace(/, out of view$/, ''); satTag = 'out of view'; }
            }
            html += `<div class="sat-pick-sat${opt.disabled ? ' disabled' : ''}${isActive ? ' active' : ''}">`;
            html += `<button type="button" class="sat-pick-sat-row"${opt.disabled ? ' disabled' : ` data-sat="${opt.value}"`}>`
                 +  `<span class="sat-pick-caret">${opt.disabled ? '' : (expanded ? '▾' : '▸')}</span>`
                 +  `<span class="sat-pick-name">${escapeHtml(satName)}</span>`
                 +  (opt.disabled ? `<span class="sat-pick-tag">${satTag}</span>` : ``)
                 +  `</button>`;
            if (expanded && def && def.bands) {
                // Daylight-dependent GOES products (reflective bands 1-6, sandwich) lock out
                // when the flight is dark for most (70%+) of its frames; the native select's options
                // are disabled the same way in updateBandOptions, but the user clicks HERE.
                const nightFlight = def.isReconApi && typeof flightMostlyDark === 'function' && flightMostlyDark();
                const isDark = b => nightFlight && (b.product === 'sandwich' || (b.band != null && b.band <= 6));
                // Pickable products list first; unavailable and night-locked ones sink below
                // them (stable sort, so band order holds within each half).
                const bySelectable = defs => defs.slice().sort((a, b2) => ((a.available === false || isDark(a)) ? 1 : 0) - ((b2.available === false || isDark(b2)) ? 1 : 0));
                // composites render several bands at once, about a minute for each new frame, so they
                // show a "slow" tag
                const renderBand = b => {
                    const unavail = b.available === false;   // api online but this product isn't being served
                    const dark = isDark(b);
                    const off = unavail || dark;
                    const on = isActive && activeBand === b.id;
                    const title = [on ? 'Click again to turn the satellite overlay off' : '', (b.isComposite && !off) ? 'Each new frame takes about a minute to render' : ''].filter(Boolean).join('\n');
                    return `<button type="button" class="sat-pick-prod${on ? ' active' : ''}${off ? ' unavailable' : ''}"`
                        + (off ? ' disabled' : ` data-sat="${opt.value}" data-band="${escapeHtml(b.id)}"`)
                        + (title ? ` title="${title}"` : '') + `>`
                        + `<span class="sat-pick-name">${escapeHtml(b.name)}</span>`
                        + (unavail ? `<span class="sat-pick-tag">unavailable</span>` : (dark ? `<span class="sat-pick-tag">night flight</span>` : (b.isComposite ? `<span class="sat-pick-tag">slow</span>` : ``))) + `</button>`;
                };
                html += `<div class="sat-pick-products">`;
                if (def.isReconApi) {
                    const spectral = def.bands.filter(b => !b.isComposite), comps = def.bands.filter(b => b.isComposite);
                    if (spectral.length) html += `<div class="sat-pick-group">Spectral Bands</div>` + bySelectable(spectral).map(renderBand).join('');
                    if (comps.length) html += `<div class="sat-pick-group">Composites</div>` + bySelectable(comps).map(renderBand).join('');
                } else {
                    html += bySelectable(def.bands).map(renderBand).join('');
                }
                html += `</div>`;
            }
            html += `</div>`;
        }
        list.innerHTML = html;
    }

    function refreshSatPicker() {
        updateSatPickerButton();
        const panel = document.getElementById('satPickerPanel');
        if (panel && !panel.classList.contains('hidden')) renderSatPickerPanel();
    }

    // the panel is position:fixed (see app.css) so it escapes the map header's z-20 stacking context
    // and layers above the pfd and hud overlays. anchor it under the button with its left edge at the
    // button's, so the TDR and Satellite columns extend right, over the MMR video beside the map
    // rather than the map whose overlays they change. its right edge stops at the media row's inner
    // edge: flush with the map header's ⛶ button when the map stands alone, or the same distance
    // inside the MMR panel's edge when the video is beside the map; past that it shifts left.
    function positionSatPicker() {
        const panel = document.getElementById('satPickerPanel'), btn = document.getElementById('satPickerBtn');
        if (!panel || !btn || panel.classList.contains('hidden')) return;
        const r = btn.getBoundingClientRect();
        panel.style.top = (r.bottom + 4) + 'px';
        panel.style.right = 'auto';
        const grid = document.getElementById('mediaGrid');
        const mpR = mapPanel.getBoundingClientRect();
        const inset = Math.max(0, mpR.right - fullscreenMapBtn.getBoundingClientRect().right);
        // a floating or fullscreen map leaves the media row, so its own panel bounds the dropdown
        const alone = !grid || mapPanel.classList.contains('float-panel') || mapPanel.classList.contains('fake-fs') || document.fullscreenElement === mapPanel;
        const edge = Math.min(window.innerWidth - 8, (alone ? mpR.right : grid.getBoundingClientRect().right) - inset);
        panel.style.left = Math.max(8, Math.min(r.left, edge - panel.offsetWidth)) + 'px';
        // end above the fixed playback bar (its live height is published as --bottom-bar-h by
        // js/11-layout.js), so an unfolded TDR section scrolls inside the panel instead of covering it
        const barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bottom-bar-h')) || 0;
        const maxH = Math.max(160, Math.min(560, window.innerHeight - (r.bottom + 4) - barH - 8));
        panel.style.maxHeight = maxH + 'px';
        // the tab body keeps one height whichever tab is open (css/app.css), up to 380px within the
        // room left under the head, toggle rows, and tabs
        const body = panel.querySelector('.ov-tab-body');
        if (body) panel.style.setProperty('--ov-body-h', Math.max(120, Math.min(380, Math.floor(maxH - (body.getBoundingClientRect().top - panel.getBoundingClientRect().top) - 2))) + 'px');
    }
    function openSatPicker() {
        const panel = document.getElementById('satPickerPanel');
        if (!panel) return;
        const sat = document.getElementById('satelliteSelect');
        // open with the active layer's products listed; the satellite section itself stays folded or
        // unfolded as the user last left it
        if (sat && sat.value !== 'none') satPickerExpanded = sat.value;
        renderSatPickerPanel();
        panel.classList.remove('hidden');
        // with no tab open and no TDR tab to pick, open the Satellite tab (still closed in 3D)
        const tdrTab = document.getElementById('tdrPickerBtn'), tdrGrp = document.getElementById('tdrControlGroup');
        const satBody = document.getElementById('satExpandBody'), tdrBody = document.getElementById('tdrExpandBody');
        const noTdr = !tdrGrp || tdrGrp.style.display === 'none' || (tdrTab && tdrTab.disabled);
        if (satBody && satBody.classList.contains('hidden') && (!tdrBody || tdrBody.classList.contains('hidden')) && noTdr) openSatSection();
        // always reopen scrolled to the top
        const tabBody = panel.querySelector('.ov-tab-body'); if (tabBody) tabBody.scrollTop = 0;
        positionSatPicker();
    }
    // the Satellite tab of the Overlays dropdown: opening it closes the TDR tab
    function openSatSection() {
        const body = document.getElementById('satExpandBody'), b = document.getElementById('satExpandBtn');
        if (!body || !body.classList.contains('hidden') || (b && b.disabled)) return;
        if (typeof tdrFoldSection === 'function') tdrFoldSection();
        body.classList.remove('hidden');
        if (b) b.setAttribute('aria-expanded', 'true');
        renderSatPickerPanel();
    }
    // satellite imagery draws on the 2D map only, so in 3D the Satellite tab and its checkbox are
    // disabled and greyed like an unavailable TDR tab, and an open Satellite tab closes
    function syncSatTab3D() {
        const is3D = document.documentElement.classList.contains('pref-tracker-3d');
        const b = document.getElementById('satExpandBtn'), cb = document.getElementById('toggleSat');
        if (b) {
            if (!b.dataset.defaultTitle) b.dataset.defaultTitle = b.title;
            b.disabled = is3D;
            b.title = is3D ? 'Satellite imagery shows on the 2D map only, so switch to the 2D Map Tracker to use it.' : b.dataset.defaultTitle;
        }
        if (cb) cb.disabled = is3D;
        if (is3D) closeSatSection();
    }
    function closeSatSection() {
        const body = document.getElementById('satExpandBody'), b = document.getElementById('satExpandBtn');
        if (body) body.classList.add('hidden');
        if (b) b.setAttribute('aria-expanded', 'false');
    }
    function closeSatPicker() { const p = document.getElementById('satPickerPanel'); if (p) p.classList.add('hidden'); }

    // apply a satellite and product together: set the satellite (which rebuilds its band options via
    // the 'change' handler), then the product, so imagery only loads once a product is actually chosen.
    function satPickerChooseProduct(satValue, bandId) {
        const sat = document.getElementById('satelliteSelect'), band = document.getElementById('satBandSelect');
        if (!sat || !band) return;
        if (sat.value !== satValue) { sat.value = satValue; sat.dispatchEvent(new Event('change')); }
        if (band.value !== bandId) { band.value = bandId; band.dispatchEvent(new Event('change')); }
        // Stay open: this is one control in the shared Overlays dropdown, so picking a layer should
        // not dismiss the storm-track and TDR toggles above.
    }
    function satPickerChooseOff() {
        const sat = document.getElementById('satelliteSelect');
        if (sat && sat.value !== 'none') { sat.value = 'none'; sat.dispatchEvent(new Event('change')); }
    }

    (function wireSatPicker() {
        const btn = document.getElementById('satPickerBtn'), list = document.getElementById('satPickerList');
        if (!btn || !list) return;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const panel = document.getElementById('satPickerPanel');
            if (panel && panel.classList.contains('hidden')) openSatPicker(); else closeSatPicker();
        });
        list.addEventListener('click', (e) => {
            // a product turns its layer on; clicking the active one again turns the overlay off
            const prod = e.target.closest('[data-band]');
            if (prod) {
                if (prod.classList.contains('active')) satPickerChooseOff();
                else satPickerChooseProduct(prod.getAttribute('data-sat'), prod.getAttribute('data-band'));
                return;
            }
            const row = e.target.closest('.sat-pick-sat-row[data-sat]');
            if (row) { const v = row.getAttribute('data-sat'); satPickerExpanded = (satPickerExpanded === v) ? null : v; renderSatPickerPanel(); }
        });
        // the Satellite tab's checkbox: unchecked hides the imagery; checked brings back the last product,
        // or opens the Satellite tab to pick one when none has been shown yet
        const satCb = document.getElementById('toggleSat');
        if (satCb) {
            satCb.closest('label').addEventListener('click', (e) => e.stopPropagation());
            satCb.addEventListener('change', () => {
                if (!satCb.checked) satPickerChooseOff();
                else if (satLastPick) satPickerChooseProduct(satLastPick.sat, satLastPick.band);
                else { satCb.checked = false; openSatSection(); positionSatPicker(); }
            });
        }
        syncSatTab3D();   // a page opened in 3D starts with the Satellite tab disabled
        // the Satellite tab opens the layer picker and closes the TDR tab
        const satExpandBtn = document.getElementById('satExpandBtn');
        if (satExpandBtn) satExpandBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSatSection();
            positionSatPicker();   // the body's height is measured once it shows
        });
        // clicking the dropdown's own OVERLAYS title row closes it, the same as the Overlays button
        const pickerHead = document.getElementById('satPickerHead');
        if (pickerHead) pickerHead.addEventListener('click', closeSatPicker);
        // outside click or esc closes, like the measure popover.
        document.addEventListener('mousedown', (e) => {
            const panel = document.getElementById('satPickerPanel');
            if (!panel || panel.classList.contains('hidden')) return;
            if (panel.contains(e.target) || btn.contains(e.target)) return;
            closeSatPicker();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSatPicker(); });
        // keep the fixed panel glued to the button as the page or media bar scrolls or the window resizes.
        window.addEventListener('resize', positionSatPicker);
        window.addEventListener('scroll', positionSatPicker, true);
        // the panel also grows after it is placed (TDR rows filling in as legs load, a scrollbar once
        // it outgrows its height), so it is re-placed on every size change
        const pickerPanel = document.getElementById('satPickerPanel');
        if (pickerPanel && typeof ResizeObserver !== 'undefined') {
            try { new ResizeObserver(() => requestAnimationFrame(positionSatPicker)).observe(pickerPanel); } catch (e) {}
        }
        // satellite tile opacity: redraw the map background at the new alpha as the user drags
        const opacitySlider = document.getElementById('satOpacitySlider'), opacityVal = document.getElementById('satOpacityVal');
        if (opacitySlider) opacitySlider.addEventListener('input', () => {
            satTileOpacity = (parseInt(opacitySlider.value) || 100) / 100;
            if (opacityVal) opacityVal.textContent = opacitySlider.value + '%';
            if (filteredData.length > 0 && trackerModeSelect.value === '2d') { bgNeedsUpdate = true; renderMapEngineFrame(currentIdx, filteredData[currentIdx]); }
        });
        updateSatPickerButton();
    })();

    pathColorSelect.addEventListener('change', () => { if (filteredData.length > 0) { if (threeDInitialized) build3DScene(); renderMapEngineFrame(currentIdx, filteredData[currentIdx]); } });
    barbColorSelect.addEventListener('change', () => { if (filteredData.length > 0) { if (threeDInitialized) build3DScene(); renderMapEngineFrame(currentIdx, filteredData[currentIdx]); } });
    document.getElementById('trackAltSelect').addEventListener('change', () => { if (filteredData.length > 0 && threeDInitialized) { build3DScene(); updateVisualComponents(currentIdx); } });
    document.getElementById('toggle8Hz').addEventListener('change', () => { if (filteredData.length > 0) updateVisualComponents(currentIdx); });

    // Clear is only usable once a point is marked: disabled (greyed) with no marks, faintly accented
    // once there are some. Kept in sync wherever customMarkers changes.
    function syncClearMarksBtn() { const b = document.getElementById('clearMarksBtn'); if (b) b.disabled = customMarkers.length === 0; }
    // okabe-ito colors, which stay distinct for the common color vision deficiencies, ordered so each mark
    // differs strongly from the one before it, the wrap back to vermillion included: vermillion, blue,
    // orange, sky blue, reddish purple, bluish green. the set's yellow and black are left out: yellow
    // vanishes on the light panels and black would read as the page ink.
    const MARK_PALETTE = ['#D55E00', '#0072B2', '#E69F00', '#56B4E9', '#CC79A7', '#009E73'];
    document.getElementById('markBtn').addEventListener('click', () => {
        if (!customMarkers.find(m => m.idx === currentIdx)) {
            const assignedColor = MARK_PALETTE[customMarkers.length % MARK_PALETTE.length];
            customMarkers.push({ idx: currentIdx, color: assignedColor }); if (threeDInitialized) sync3DMarkers(); updateVisualComponents(currentIdx);
            syncClearMarksBtn();
        }
    });
    document.getElementById('clearMarksBtn').addEventListener('click', () => { customMarkers = []; if (threeDInitialized) sync3DMarkers(); updateVisualComponents(currentIdx); syncClearMarksBtn(); });
    document.getElementById('simpleTrackerIcon').addEventListener('change', () => { if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); });

    document.getElementById('togglePfd').addEventListener('change', (e) => {
        // Reveal the Press->GPS Alt sub-option in its reserved slot (elbow-connected under PFD),
        // rather than inserting a cell that reflows the other filters.
        const gpsContainer = document.getElementById('gpsAltContainer');
        gpsContainer.classList.toggle('child-off', !e.target.checked);
        if (!e.target.checked) document.getElementById('toggleGpsAlt').checked = false;
        if (filteredData.length > 0) { const pfd = document.getElementById('pfdOverlay'); pfd.style.display = e.target.checked ? 'block' : 'none'; resizeCanvasLayout(); updateVisualComponents(currentIdx); }
        if (typeof fitSatColorLegend === 'function') fitSatColorLegend();   // the satellite color bar makes room for the display
    });

    // Metric HUD and Pitch HUD (3D) in Settings: a class on the map panel hides each box (css/app.css),
    // so the code that fills and shows them runs unchanged. the pitch box then rechecks its spot,
    // since it moves beside the metric hud only when the two would overlap.
    const syncHudToggles = () => {
        mapPanel.classList.toggle('metric-hud-off', !document.getElementById('toggleMetricHud').checked);
        mapPanel.classList.toggle('pitch-hud-off', !document.getElementById('togglePitchHud').checked);
        if (typeof fitAttitudeHud === 'function') fitAttitudeHud();
    };
    document.getElementById('toggleMetricHud').addEventListener('change', syncHudToggles);
    document.getElementById('togglePitchHud').addEventListener('change', syncHudToggles);

    // the mini playback bar carries a copy of the units menu; both follow #unitsSelect
    document.getElementById('unitsSelect').addEventListener('change', () => {
        const mini = document.getElementById('miniUnitsSelect'); if (mini) mini.value = unitSystem();
        if (filteredData.length > 0) { buildChartLayout(); updateVisualComponents(currentIdx); }
    });
    document.getElementById('toggleGpsAlt').addEventListener('change', () => { if (filteredData.length > 0) { if (trackerModeSelect.value === '3d') build3DScene(); updateVisualComponents(currentIdx); } });
    
    videoSyncMode.addEventListener('change', (e) => {
        if (e.target.value === 'auto') { document.getElementById('videoStartInput').disabled = true; document.getElementById('forceSyncBtn').style.display = 'inline-block'; }
        else {
            if (videoLoaded) document.getElementById('videoStartInput').disabled = false; document.getElementById('forceSyncBtn').style.display = 'none';
        }
        applySyncModeLock();
        refreshSyncingIndicator();  // hide the badge immediately when leaving Auto-Sync
    });
