/* Mission Visualizer, PFD attitude indicator + HUD text
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order. */

    // Slip/skid ball deflection in [-1, 1] (full scale = the G1000 trapezoid's travel), or null.
    // Prefers the gust probe's measured sideslip angle (beta); without it, ESTIMATES lateral
    // balance from the coordinated-turn relation g*tan(roll) = V*(heading rate) using the
    // neighboring 1Hz samples, a skidding turn deflects the ball to the outside, a slipping
    // one to the low side, exactly like the real instrument.
    // The estimate is a rigid-body inference from roll, heading rate and speed, NOT a measurement:
    // it assumes a steady coordinated turn and ignores the actual side force, so it is indicative
    // only. Callers cannot tell the two apart from the return value, so if a future change needs to
    // mark the estimate on screen, branch here rather than at the draw site. The PFD's help text
    // (index.html) and the README appendix both say which flights have the measured version.
    function pfdSlipDeflection(d) {
        if (availableMetrics.has('beta') && d.beta !== null && d.beta !== undefined) return Math.max(-1, Math.min(1, d.beta / 6));
        if (d.roll === null || !filteredData.length || filteredData.length < 3) return null;
        const i = Math.max(1, Math.min(currentIdx, filteredData.length - 2));
        const p = filteredData[i - 1], n = filteredData[i + 1];
        if (!p || !n || p.th === null || n.th === null) return null;
        const dt = n.absSeconds - p.absSeconds; if (dt <= 0 || dt > 30) return null;
        let dPsi = n.th - p.th; if (dPsi > 180) dPsi -= 360; if (dPsi < -180) dPsi += 360;
        const psiDot = dPsi * Math.PI / 180 / dt;
        const spdKt = d.tas !== null ? d.tas : d.ias; if (spdKt === null || spdKt < 30) return null;
        const V = spdKt * 0.514444;
        const latG = (9.81 * Math.tan(d.roll * Math.PI / 180) - V * psiDot) / 9.81;
        return Math.max(-1, Math.min(1, latG / 0.15));
    }

    // Ground speed (kt) DERIVED from the neighboring position samples: the log has no GS channel, so
    // this is a computed value, not a recorded one. Drawn in the muted colour on the data strip below
    // to keep it visually apart from the recorded OAT/TAS/IAS beside it.
    function pfdGroundSpeedKt() {
        if (!filteredData.length || filteredData.length < 3) return null;
        const i = Math.max(1, Math.min(currentIdx, filteredData.length - 2));
        const p = filteredData[i - 1], n = filteredData[i + 1];
        if (!p || !n) return null;
        const dt = n.absSeconds - p.absSeconds; if (dt <= 0 || dt > 30) return null;
        return getDistanceNM(p.lat, p.lon, n.lat, n.lon) / (dt / 3600);
    }

    function renderPFD(d) {
        const c = document.getElementById('pfdCanvas'); if (!c || !c.getContext) return; const ctx = c.getContext('2d');
        // The backing store is devicePixelRatio-scaled (sized in resizeCanvasLayout); all layout
        // below works in logical CSS pixels through this base transform, keeping text crisp on HiDPI.
        const dpr = window.devicePixelRatio || 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = c.width / dpr; const h = c.height / dpr; const cx = w / 2; const cy = h / 2;
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);   // solid black behind the tapes, so the map never shows through
        const usys = unitSystem(), useGps = !document.getElementById('toggleGpsAlt').checked;
        // The tape prefers IAS like a real G1000 (TAS gets its own data strip below); falls back to TAS.
        const hasAttitude = d.pitch !== null || d.roll !== null, pitch = d.pitch || 0, roll = d.roll || 0;
        // Under 8Hz smoothing the row carries synthesized turbulence micro-motion in pitch/roll and the
        // altitudes (getInterpolatedRow), with the un-jittered values alongside under *Raw. The horizon
        // and bank pointer above keep the jittered pitch/roll: that rocking IS the point, and an
        // attitude picture is not a digit. Everything with a NUMBER on it reads through meas() instead,
        // so no altitude the PFD prints is invented. Falls back to the plain key when smoothing is off
        // (the raw 1 Hz row has no *Raw fields).
        const meas = (k) => (d[k + 'Raw'] !== undefined ? d[k + 'Raw'] : d[k]);
        const mGpsAlt = meas('gpsAlt'), mPAlt = meas('pAlt'), mRadAlt = meas('radAlt');
        const iasVal = (availableMetrics.has('ias') && d.ias !== null) ? d.ias : null;
        const spd = iasVal !== null ? iasVal : (d.tas !== null ? d.tas : null);
        let rawAlt = useGps ? (mGpsAlt !== null ? mGpsAlt : (mPAlt !== null ? mPAlt : (mRadAlt !== null ? mRadAlt : null))) : (mPAlt !== null ? mPAlt : (mGpsAlt !== null ? mGpsAlt : (mRadAlt !== null ? mRadAlt : null)));
        const altFt = unitConverted('gpsAlt', usys), vsiFpm = unitConverted('acVs', usys);
        const alt = rawAlt !== null ? (altFt ? rawAlt / 0.3048 : rawAlt) : null;
        // the aircraft's vertical speed channel (or the smoothed GPS climb rate on the G-IV); the
        // second by second pressure altitude difference is only a last resort, since it spikes in turbulence.
        const rawVsi = d.acVs ?? d.computedVsi ?? 0; const vsi = vsiFpm ? rawVsi * 196.8504 : rawVsi;
        const hdg = d.th !== null ? d.th : (d.gTrack !== null ? d.gTrack : null);
        const altUnit = altFt ? 'FT' : 'M', vsiUnitChars = vsiFpm ? ['F','P','M'] : ['M','/','S'], altPxPerUnit = altFt ? (h / 1600) : (h / 400), altStep = altFt ? 100 : 20, altMajorStep = altFt ? 500 : 100, vsiMax = vsiFpm ? 2000 : 10; 
        const leftW = Math.max(32, Math.floor(w * 0.18)), rightW = Math.max(32, Math.floor(w * 0.18)), vsiW = Math.max(8, Math.floor(w * 0.05)), rightX = w - rightW - vsiW, vsiX = w - vsiW, botY = h - Math.max(26, Math.floor(h * 0.14));
        const fSize = w > 200 ? 12 : 9, fSizeLg = w > 200 ? 13 : 10, bugH = w > 200 ? 24 : 18;
        const pitchRatio = h / 50, spdPxPerKt = h / 80, hdgPxPerDeg = w / 71;
        // the tapes are narrow at every size, so each readout is measured and takes the largest font that
        // fits its box. fitFont sets the font, stepping down from px by halves to 6 at the least. small
        // is the docked display, 112 to 138px wide, which has its own tighter spacing.
        const small = w <= 200;
        const fitFont = (text, maxW, px, weight, family) => {
            for (; ; px -= 0.5) { ctx.font = weight + px + 'px ' + family; if (px <= 6 || ctx.measureText(text).width <= maxW) return px; }
        };

        ctx.save(); ctx.rect(leftW, 0, w - leftW - rightW - vsiW, botY); ctx.clip();
        ctx.translate(cx, cy); if (hasAttitude) { ctx.rotate(-roll * Math.PI / 180); ctx.translate(0, pitch * pitchRatio); }
        ctx.fillStyle = '#1c75bc'; ctx.fillRect(-w, -h*2, w*2, h*2); ctx.fillStyle = '#6a4724'; ctx.fillRect(-w, 0, w*2, h*2);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-w, 0); ctx.lineTo(w, 0); ctx.stroke();

        if (hasAttitude) {
            // G1000-style ladder: 10° majors with labels both sides, 5° mediums, 2.5° minors
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.font = fSize + 'px sans-serif';
            const ladderStep = w > 180 ? 2.5 : 5;
            for (let i = -90; i <= 90; i += ladderStep) {
                if (i === 0) continue;
                const y = -i * pitchRatio;
                let pWidth, lw;
                if (i % 10 === 0) { pWidth = w * 0.15; lw = 2; } else if (i % 5 === 0) { pWidth = w * 0.085; lw = 1.5; } else { pWidth = w * 0.04; lw = 1; }
                ctx.lineWidth = lw;
                ctx.beginPath(); ctx.moveTo(-pWidth, y); ctx.lineTo(pWidth, y); ctx.stroke();
                if (i % 10 === 0) { ctx.fillText('' + Math.abs(i), -pWidth - 13, y); ctx.fillText('' + Math.abs(i), pWidth + 13, y); }
            }
            ctx.lineWidth = 2;
        }
        ctx.restore();

        // fixed bank scale, roll pointer following the horizon, slip/skid trapezoid (G1000 style)
        const ww = w - leftW - rightW - vsiW;
        const bankR = Math.min(ww * 0.42, botY * 0.42), k = Math.max(0.7, Math.min(1.5, w / 250));
        ctx.save(); ctx.rect(leftW, 0, ww, botY); ctx.clip(); ctx.translate(cx, cy);
        ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff';
        [[-60, 12], [-45, 7], [-30, 12], [-20, 7], [-10, 7], [10, 7], [20, 7], [30, 12], [45, 7], [60, 12]].forEach(([a, len]) => {
            const rad = (a - 90) * Math.PI / 180;
            ctx.lineWidth = (a % 30 === 0) ? 2 : 1.5;
            ctx.beginPath(); ctx.moveTo(Math.cos(rad) * bankR, Math.sin(rad) * bankR); ctx.lineTo(Math.cos(rad) * (bankR + len * k), Math.sin(rad) * (bankR + len * k)); ctx.stroke();
        });
        // fixed zero-reference triangle at the scale's apex, pointing down
        ctx.beginPath(); ctx.moveTo(0, -bankR); ctx.lineTo(-5 * k, -bankR - 9 * k); ctx.lineTo(5 * k, -bankR - 9 * k); ctx.closePath(); ctx.fill();
        if (hasAttitude) {
            ctx.rotate(-roll * Math.PI / 180);
            ctx.fillStyle = '#facc15';
            ctx.beginPath(); ctx.moveTo(0, -bankR + 2); ctx.lineTo(-6 * k, -bankR + 13 * k); ctx.lineTo(6 * k, -bankR + 13 * k); ctx.closePath(); ctx.fill();
            // slip/skid indicator: the trapezoid under the pointer slides laterally; full-scale
            // deflection turns it red (grossly uncoordinated / data limit)
            const ball = pfdSlipDeflection(d);
            if (ball !== null) {
                const off = ball * 13 * k;
                ctx.fillStyle = Math.abs(ball) > 0.99 ? '#f87171' : '#facc15';
                ctx.beginPath();
                ctx.moveTo(off - 6 * k, -bankR + 16 * k); ctx.lineTo(off + 6 * k, -bankR + 16 * k);
                ctx.lineTo(off + 8 * k, -bankR + 22 * k); ctx.lineTo(off - 8 * k, -bankR + 22 * k);
                ctx.closePath(); ctx.fill();
            }
        }
        ctx.restore();

        // Wind data box over the horizon's lower-left (the G1000's wind display):
        // arrow shows where the wind is blowing in the nose-up frame, digits are speed.
        if (availableMetrics.has('windSpd') && d.windSpd !== null && d.windDir !== null && hdg !== null) {
            const windText = d.windSpd.toFixed(0) + 'KT';
            const bx = leftW + (small ? 3 : 5), bh = 24 * k, by = botY - bh - 5, textX = bx + (small ? 13 : 22 * k);
            let bw = 56 * k;
            fitFont(windText, rightX - 4 - textX, fSize, 'bold ', 'monospace');
            const windFont = ctx.font, windW = textX - bx + ctx.measureText(windText).width + 2;
            bw = small ? windW : Math.max(bw, windW);
            ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(bx, by, bw, bh);
            ctx.save(); ctx.translate(bx + (small ? 6.5 : 12 * k), by + bh / 2);
            ctx.rotate((d.windDir + 180 - hdg) * Math.PI / 180);
            ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(0, 7 * k); ctx.lineTo(0, -3 * k); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, -8 * k); ctx.lineTo(-3.5 * k, -2 * k); ctx.lineTo(3.5 * k, -2 * k); ctx.closePath(); ctx.fill();
            ctx.restore();
            ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = windFont;
            ctx.fillText(windText, textX, by + bh / 2);
        }

        ctx.save(); ctx.strokeStyle = '#facc15'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(cx - w*0.16, cy); ctx.lineTo(cx - w*0.06, cy); ctx.lineTo(cx, cy + w*0.04); ctx.lineTo(cx + w*0.06, cy); ctx.lineTo(cx + w*0.16, cy); ctx.stroke(); ctx.fillStyle = '#facc15'; ctx.fillRect(cx - 2, cy - 2, 4, 4); ctx.restore();
        ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, leftW, botY); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(leftW, 0); ctx.lineTo(leftW, botY); ctx.stroke();
        
        ctx.save(); ctx.rect(0, 0, leftW, botY); ctx.clip(); ctx.fillStyle = '#fff'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.font = fSize + 'px monospace';
        if (spd !== null) {
            let startSpd = Math.floor((spd - (cy / spdPxPerKt)) / 10) * 10; let endSpd = Math.ceil((spd + (cy / spdPxPerKt)) / 10) * 10;
            for (let s = startSpd; s <= endSpd; s += 10) { if (s < 0) continue; let y = cy - (s - spd) * spdPxPerKt; ctx.beginPath(); ctx.moveTo(leftW - 8, y); ctx.lineTo(leftW, y); ctx.stroke(); if (s % 20 === 0) ctx.fillText(s, leftW - 10, y); }
        }
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, leftW - 0.5, fSize + 6);   // the scale passes under its label
        ctx.fillStyle = '#38bdf8'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = 'bold ' + (fSize) + 'px sans-serif'; ctx.fillText(iasVal !== null ? 'IAS' : 'TAS', leftW / 2, 4); ctx.restore();
        
        ctx.fillStyle = '#000'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.fillRect(4, cy - bugH/2, leftW - 4, bugH); ctx.strokeRect(4, cy - bugH/2, leftW - 4, bugH); ctx.fillStyle = spd !== null ? '#fff' : '#888'; ctx.textAlign = 'center'; ctx.font = 'bold ' + fSizeLg + 'px monospace'; ctx.fillText(spd !== null ? spd.toFixed(0) : '---', leftW / 2 + 2, cy + 1);

        ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(rightX, 0, rightW, botY); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(rightX, 0); ctx.lineTo(rightX, botY); ctx.stroke();
        
        ctx.save(); ctx.rect(rightX, 0, rightW, botY); ctx.clip(); ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = fSize + 'px monospace';
        if (alt !== null) {
            let startAlt = Math.floor((alt - (cy / altPxPerUnit)) / altStep) * altStep; let endAlt = Math.ceil((alt + (cy / altPxPerUnit)) / altStep) * altStep;
            const tick = 4, numX = rightX + 6;
            fitFont(String(endAlt), rightW - 7, fSize, '', 'monospace');
            for (let a = startAlt; a <= endAlt; a += altStep) { let y = cy - (a - alt) * altPxPerUnit; ctx.beginPath(); ctx.moveTo(rightX, y); ctx.lineTo(rightX + tick, y); ctx.stroke(); if (a % altMajorStep === 0) ctx.fillText(a, numX, y); }
        }
        // small source tag under the unit, naming which altitude the tape is actually showing
        const altSrc = useGps ? (mGpsAlt !== null ? 'GPS' : (mPAlt !== null ? 'PRESS' : (mRadAlt !== null ? 'RAD' : ''))) : (mPAlt !== null ? 'PRESS' : (mGpsAlt !== null ? 'GPS' : (mRadAlt !== null ? 'RAD' : '')));
        ctx.fillStyle = '#000'; ctx.fillRect(rightX + 0.5, 0, rightW, altSrc ? fSize + 14 : fSize + 6);
        ctx.fillStyle = '#38bdf8'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = 'bold ' + (fSize) + 'px sans-serif'; ctx.fillText(altUnit, rightX + rightW / 2, 4);
        if (altSrc) { ctx.font = 'bold ' + Math.max(7, fSize - 4) + 'px sans-serif'; ctx.fillStyle = 'rgba(56,189,248,0.75)'; ctx.fillText(altSrc, rightX + rightW / 2, 5 + fSize); }
        ctx.restore();
        
        ctx.fillStyle = '#000'; ctx.fillRect(rightX, cy - bugH / 2 - 1, rightW, bugH + 2);   // covers scale digits beside the box
        ctx.fillStyle = '#000'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.fillRect(rightX, cy - bugH/2, rightW - 4, bugH); ctx.strokeRect(rightX, cy - bugH/2, rightW - 4, bugH); ctx.fillStyle = alt !== null ? '#fff' : '#888'; ctx.textAlign = 'center'; ctx.font = 'bold ' + fSizeLg + 'px monospace'; if (alt !== null) fitFont(alt.toFixed(0), rightW - 7, fSizeLg, 'bold ', 'monospace'); ctx.fillText(alt !== null ? alt.toFixed(0) : '---', rightX + rightW / 2 - 2, cy + 1);

        // Radar-altimeter readout under the altitude box when low (like the G1000's RA on approach)
        if (availableMetrics.has('radAlt') && mRadAlt !== null && mRadAlt / 0.3048 < 2500) {
            const raVal = altFt ? mRadAlt / 0.3048 : mRadAlt;
            ctx.fillStyle = '#000'; ctx.fillRect(rightX, cy + bugH / 2 + 3, rightW, 14 * k);
            ctx.fillStyle = '#38bdf8'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            fitFont('RA ' + raVal.toFixed(0), rightW - 5, Math.max(8, fSize - 2), 'bold ', 'monospace');
            ctx.fillText('RA ' + raVal.toFixed(0), rightX + (rightW - 4) / 2, cy + bugH / 2 + 3 + 7 * k);
        }

        ctx.fillStyle = 'rgba(0,0,0,0.8)'; ctx.fillRect(vsiX, 0, vsiW, botY); ctx.beginPath(); ctx.moveTo(vsiX, cy); ctx.lineTo(w, cy); ctx.strokeStyle = '#888'; ctx.stroke();
        ctx.fillStyle = '#38bdf8'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; let vsiFontSize = Math.max(8, fSize - 3); ctx.font = 'bold ' + vsiFontSize + 'px sans-serif';
        vsiUnitChars.forEach((char, i) => { ctx.fillText(char, vsiX + vsiW/2, 2 + vsiFontSize * i); });

        if (alt !== null && vsi !== 0) {
            let maxDeflectionPx = (botY - 20) / 2; let vsiHeight = Math.max(-maxDeflectionPx, Math.min(maxDeflectionPx, (vsi / vsiMax) * maxDeflectionPx));
            if (!small) vsiHeight = Math.max(vsiHeight, cy - botY + 1);   // a full descent stops above the corner strip
            ctx.fillStyle = vsi > 0 ? '#7dd3fc' : '#ef4444';
            ctx.beginPath(); ctx.moveTo(vsiX + vsiW/2, cy); ctx.lineTo(vsiX + vsiW/2, cy - vsiHeight); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = Math.max(2, vsiW * 0.25); ctx.stroke();
            ctx.beginPath(); let arrowOffset = vsi > 0 ? 5 : -5; ctx.moveTo(vsiX + 2, cy - vsiHeight + arrowOffset); ctx.lineTo(vsiX + vsiW - 2, cy - vsiHeight + arrowOffset); ctx.lineTo(vsiX + vsiW/2, cy - vsiHeight); ctx.fill();
        }

        ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(leftW, botY, w - leftW - rightW - vsiW, h - botY); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(leftW, botY); ctx.lineTo(w - rightW - vsiW, botY); ctx.stroke();
        ctx.save(); ctx.rect(leftW, botY, w - leftW - rightW - vsiW, h - botY); ctx.clip(); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = fSize + 'px monospace';
        const hdgWidth = w - leftW - rightW - vsiW; const centerHdgX = leftW + hdgWidth / 2;

        if (hdg !== null) {
            let startHdg = Math.floor(hdg - (hdgWidth / 2 / hdgPxPerDeg)); let endHdg = Math.ceil(hdg + (hdgWidth / 2 / hdgPxPerDeg));
            for (let h_idx = startHdg; h_idx <= endHdg; h_idx++) {
                if (h_idx % 5 === 0) {
                    let x = centerHdgX + (h_idx - hdg) * hdgPxPerDeg; let displayHdg = (h_idx % 360 + 360) % 360; let isMajor = h_idx % 10 === 0;
                    ctx.beginPath(); ctx.moveTo(x, botY); ctx.lineTo(x, botY + (isMajor ? 8 : 4)); ctx.stroke();
                    if (isMajor) { let text = displayHdg.toString(); if (displayHdg === 0) text = 'N'; else if (displayHdg === 90) text = 'E'; else if (displayHdg === 180) text = 'S'; else if (displayHdg === 270) text = 'W'; else text = (displayHdg / 10).toString(); ctx.fillText(text, x, botY + 10); }
                }
            }
            // Ground-track diamond on the tape (the HSI's track indicator)
            if (d.gTrack !== null && d.th !== null) {
                let dTrk = d.gTrack - hdg; while (dTrk > 180) dTrk -= 360; while (dTrk < -180) dTrk += 360;
                const tx = centerHdgX + dTrk * hdgPxPerDeg;
                ctx.fillStyle = '#9aa1ad';
                ctx.beginPath(); ctx.moveTo(tx, botY + 1); ctx.lineTo(tx + 4, botY + 7); ctx.lineTo(tx, botY + 13); ctx.lineTo(tx - 4, botY + 7); ctx.closePath(); ctx.fill();
                ctx.fillStyle = '#fff';
            }
        }
        ctx.restore();
        
        ctx.font = 'bold ' + fSizeLg + 'px monospace';
        const hdgHalf = small ? ctx.measureText('000°').width / 2 + 2 : 22;
        ctx.fillStyle = '#000'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.fillRect(centerHdgX - hdgHalf, botY, hdgHalf * 2, bugH); ctx.strokeRect(centerHdgX - hdgHalf, botY, hdgHalf * 2, bugH); ctx.fillStyle = hdg !== null ? '#fff' : '#888';
        ctx.fillText(hdg !== null ? ((hdg % 360 + 360) % 360).toFixed(0) + '°' : '---', centerHdgX, botY + 4);

        // G1000-style data strips in the bottom corners: OAT + GS on the left, TAS (+IAS) on the right.
        const half = (h - botY) / 2;
        // the left values reach past the speed tape to the heading box, on a solid strip the heading
        // scale passes under. speeds are in knots at every unit setting, so the strips leave the unit off.
        const pad = small ? 2 : 3, leftMax = centerHdgX - hdgHalf - 1;
        const cornerF = Math.min(fitFont('OAT-00°', leftMax - pad - 3, Math.max(8, fSize - 1), 'bold ', 'monospace'),
            fitFont('TAS000', rightW + vsiW - pad - 3, Math.max(8, fSize - 1), 'bold ', 'monospace'));
        ctx.font = 'bold ' + cornerF + 'px monospace';
        const valX = ctx.measureText('OAT').width + 2;
        const leftEnd = Math.min(leftMax, Math.max(leftW, pad + valX + ctx.measureText('-00°').width + 1));
        ctx.fillStyle = '#000'; ctx.fillRect(0, botY, leftEnd, h - botY); ctx.fillRect(rightX, botY, rightW + vsiW, h - botY);
        ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        const oat = d.tempr !== null ? (unitConverted('tempr', usys) ? d.tempr * 9 / 5 + 32 : d.tempr).toFixed(0) + '°' : '---';
        ctx.fillStyle = '#38bdf8'; ctx.fillText('OAT', pad, botY + half * 0.7);
        ctx.fillStyle = '#fff'; ctx.fillText(oat, pad + valX, botY + half * 0.7);
        const gs = pfdGroundSpeedKt();
        ctx.fillStyle = '#38bdf8'; ctx.fillText('GS', pad, botY + half * 1.6);
        ctx.fillStyle = '#9aa1ad'; ctx.fillText(gs !== null ? gs.toFixed(0) : '---', pad + valX, botY + half * 1.6);
        ctx.fillStyle = '#38bdf8'; ctx.fillText('TAS', rightX + pad, botY + half * 0.7);
        ctx.fillStyle = '#fff'; ctx.fillText(d.tas !== null ? d.tas.toFixed(0) : '---', rightX + pad + valX, botY + half * 0.7);
        if (iasVal !== null) {
            ctx.fillStyle = '#38bdf8'; ctx.fillText('IAS', rightX + pad, botY + half * 1.6);
            ctx.fillStyle = '#fff'; ctx.fillText(iasVal.toFixed(0), rightX + pad + valX, botY + half * 1.6);
        }
    }

    // the display animates to its new size when it expands or docks; redraw it once it settles, so the
    // picture is drawn at the size it is shown
    document.getElementById('pfdOverlay').addEventListener('transitionend', e => { if (e.propertyName === 'width') resizeCanvasLayout(); });

    function renderHUD(d) {
        const sf = (val, dec) => val !== null && val !== undefined ? val.toFixed(dec) : 'NaN';
        const addHUD = (label, valStr, isTemp=false) => `<d>${label.padEnd(13, ' ')}: <span${isTemp?' class="temp-val"':''}>${valStr}</span></d>`;

        // a value that reads in the same unit either way. the ones that follow the imperial toggle
        // go through formatReading (js/07-ui-controls.js) instead.
        const reading = (v, dec, unit) => v !== null && v !== undefined ? sf(v, dec) + unit : 'NaN';

        const usys = unitSystem();

        // hemisphere from the sign, never assumed: an eastern-hemisphere or southern flight must not
        // read as N/W. matches js/17-charts.js and js/18b-flight-search.js.
        const hemi = (v, pos, neg) => `${sf(Math.abs(v), 3)}°${v !== null && v !== undefined ? (v >= 0 ? pos : neg) : ''}`;

        let h = addHUD('TIME (UTC)', `${d.time.slice(0,2)}:${d.time.slice(2,4)}:${d.time.slice(4)}`);
        h += addHUD('LATITUDE', hemi(d.lat, 'N', 'S'));
        h += addHUD('LONGITUDE', hemi(d.lon, 'E', 'W'));

        const gAltDisp = formatReading(d.gpsAlt, 'gpsAlt', 0, usys, [' m', ' ft']);
        const pAltDisp = formatReading(d.pAlt, 'pAlt', 0, usys, [' m', ' ft']);
        const rAltDisp = formatReading(d.radAlt, 'radAlt', 0, usys, [' m', ' ft']);
        const dValueDisp = formatReading(d.dValue, 'dValue', 0, usys, [' m', ' ft']);

        // core altitude lines: GPS altitude first, pressure altitude beneath it.
        if (availableMetrics.has('gpsAlt')) h += addHUD('GPS ALT', gAltDisp);
        if (availableMetrics.has('pAlt')) h += addHUD('PRESS ALT', pAltDisp);

        if (availableMetrics.has('sfcPr')) h += addHUD('SFC PRESS', reading(d.sfcPr, 1, ' mb'));
        if (availableMetrics.has('windSpd')) h += addHUD('WIND SPEED', reading(d.windSpd, 1, ' kt'));
        if (availableMetrics.has('tempr')) h += addHUD('AMBIENT TEMP', formatReading(d.tempr, 'tempr', 1, usys, [' °C', ' °F']), true);
        if (availableMetrics.has('dewpt')) h += addHUD('DEW POINT', formatReading(d.dewpt, 'dewpt', 1, usys, [' °C', ' °F']), true);

        // core metrics end here. extra metrics live below the fold and scroll into view, so the
        // HUD stays pinned to its core size and never covers content above.
        const coreHtml = h;
        let extraHtml = `<div style="border-top:1px solid #38bdf8; margin:6px 0; padding-top:4px; opacity:0.6; font-size:9px;">EXTRA EXTRACTED METRICS</div>`;
        const addExtra = (label, valStr, isTemp=false) => { extraHtml += addHUD(label, valStr, isTemp); };

        if (availableMetrics.has('pitch')) addExtra('PITCH', reading(d.pitch, 1, '°'));
        if (availableMetrics.has('roll')) addExtra('ROLL', reading(d.roll, 1, '°'));
        if (availableMetrics.has('driftAngle')) addExtra('DRIFT ANGLE', reading(d.driftAngle, 1, '°'));
        if (availableMetrics.has('alpha')) addExtra('ALPHA (AOA)', reading(d.alpha, 2, '°'));
        if (availableMetrics.has('beta')) addExtra('BETA (SLIP)', reading(d.beta, 2, '°'));
        if (availableMetrics.has('loadFactor')) addExtra('LOAD FACTOR', reading(d.loadFactor, 2, ' g'));
        if (availableMetrics.has('acVs')) addExtra('VERT SPEED', formatReading(d.acVs, 'acVs', unitConverted('acVs', usys) ? 0 : 1, usys, [' m/s', ' ft/min']));
        if (availableMetrics.has('accZ')) addExtra('VERT ACCEL', formatReading(d.accZ, 'accZ', 2, usys, [' m/s²', ' ft/s²']));
        if (availableMetrics.has('radAlt')) addExtra('RADAR ALT', rAltDisp);
        if (availableMetrics.has('dValue')) addExtra('D-VALUE', dValueDisp);
        if (availableMetrics.has('tas')) addExtra('TRUE AIRSPD', reading(d.tas, 1, ' kt'));
        if (availableMetrics.has('ias')) addExtra('IND AIRSPD', reading(d.ias, 1, ' kt'));
        if (availableMetrics.has('th')) addExtra('TRUE HEADING', reading(d.th, 1, '°'));
        if (availableMetrics.has('gTrack')) addExtra('GROUND TRACK', reading(d.gTrack, 1, '°'));
        if (availableMetrics.has('vtWnd')) addExtra('VERT WIND', formatReading(d.vtWnd, 'vtWnd', unitConverted('vtWnd', usys) ? 0 : 1, usys, [' m/s', ' ft/min']));
        if (availableMetrics.has('mixRate')) addExtra('MIXING RATIO', reading(d.mixRate, 2, ' g/kg'));
        if (availableMetrics.has('thetaE')) addExtra('THETA E', reading(d.thetaE, 1, ' K'), true);
        if (availableMetrics.has('pressure')) addExtra('FL PRESS', reading(d.pressure, 1, ' mb'));

        const prevScroll = hud.scrollTop;
        hud.innerHTML = `<div id="hudCore">${coreHtml}</div><div id="hudExtra">${extraHtml}</div>`;
        const coreEl = document.getElementById('hudCore');
        if (coreEl) hud.style.maxHeight = (coreEl.offsetHeight + 28) + 'px';  // pin to core height; extra scrolls below
        hud.scrollTop = prevScroll;
    }

