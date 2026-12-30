/* Mission Visualizer, 2D map projection + render engine
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order. */

    // Shift a longitude into the flight-centered window [lonDomainCenter-180, lonDomainCenter+180)
    // so a dateline-crossing flight (e.g. Hawaii -> Asia) projects continuously instead of
    // snapping across the whole map. Identity (lonDomainCenter 0) for normal flights.
    function wrapLon(lon) {
        if (!lonDomainCenter) return lon;
        return ((lon - lonDomainCenter) % 360 + 540) % 360 - 180 + lonDomainCenter;
    }

    function calculateMapScales() {
        const rawLons = filteredData.map(d => d.lon); const lats = filteredData.map(d => d.lat);
        // A dateline crosser reads as a ~360-degree raw span "the wrong way round". Re-center
        // the longitude domain on the flight's circular-mean longitude so bounds, zoom, and
        // every layer projected through getX stay continuous.
        lonDomainCenter = 0;
        if (rawLons.length && Math.max(...rawLons) - Math.min(...rawLons) > 180) {
            let sx = 0, sy = 0;
            rawLons.forEach(l => { const r = l * Math.PI / 180; sx += Math.cos(r); sy += Math.sin(r); });
            lonDomainCenter = Math.atan2(sy, sx) * 180 / Math.PI;
        }
        const lons = rawLons.map(wrapLon);
        const minLon = Math.min(...lons), maxLon = Math.max(...lons), minLat = Math.min(...lats), maxLat = Math.max(...lats);
        const centerLon = (minLon + maxLon)/2; const centerLat = (minLat + maxLat)/2;
        deltaLon = (maxLon - minLon)*1.6 || 0.2; deltaLat = (maxLat - minLat)*1.6 || 0.2;
        const cosLat = Math.cos(centerLat * Math.PI/180);
        // Default framing is never tighter than a 200 km radius around the flight; wheel/drag
        // (mapScale/mapOffset) still override it for closer looks.
        const minSpanDeg = 400 / 111;
        deltaLat = Math.max(deltaLat, minSpanDeg);
        deltaLon = Math.max(deltaLon, minSpanDeg / Math.max(0.2, cosLat));
        const canvasRatio = cssW / cssH; const dataRatio = (deltaLon * cosLat) / deltaLat;
        if (dataRatio > canvasRatio) deltaLat = (deltaLon * cosLat) / canvasRatio; else deltaLon = (deltaLat * canvasRatio) / cosLat;
        plotMinLon = centerLon - deltaLon/2; plotMaxLon = centerLon + deltaLon/2; plotMinLat = centerLat - deltaLat/2; plotMaxLat = centerLat + deltaLat/2;
    }

    // The user's live pan/zoom is stored as pixel offsets (mapOffsetX/Y) and a scale relative to
    // the current canvas size and base frame; a resize or a base reframe (fullscreen, window
    // resize) changes both and the same pixels then point at a different place, so the view jumps.
    // Capturing the viewport as geography (its center lon/lat and visible lon span) and re-applying
    // it after keeps what the user was looking at fixed across the change.
    function isMapPanned() { return mapScale !== 1 || mapOffsetX !== 0 || mapOffsetY !== 0; }
    function getMapViewportGeo() {
        if (!deltaLon || !deltaLat || !cssW || !cssH) return null;
        const lxC = (cssW / 2 - mapOffsetX) / mapScale, lyC = (cssH / 2 - mapOffsetY) / mapScale;
        return {
            cLon: plotMinLon + (lxC / cssW) * deltaLon,
            cLat: plotMinLat + ((cssH - lyC) / cssH) * deltaLat,
            spanLon: deltaLon / mapScale   // visible degrees of longitude, the zoom level in geo terms
        };
    }
    function applyMapViewportGeo(v) {
        if (!v || !deltaLon || !cssW || !cssH) return;
        mapScale = deltaLon / v.spanLon;
        mapOffsetX = cssW / 2 - mapScale * getX(v.cLon);
        mapOffsetY = cssH / 2 - mapScale * getY(v.cLat);
    }

    // Follow-the-aircraft: the 2D map keeps the current plane position at screen center until the
    // user pans or zooms (which flips followAircraft2D off and reveals the recenter button).
    const FOLLOW_SPAN_KM = 190;   // visible width, in km, when following (framed around the plane)
    function centerMapOnPlane2D(d) {
        if (!d || !cssW || !cssH) return;
        mapOffsetX = cssW / 2 - mapScale * getX(d.lon);
        mapOffsetY = cssH / 2 - mapScale * getY(d.lat);
    }
    // Engage follow and center on the plane. On load it also zooms in to the follow framing; the
    // recenter button passes keepZoom so it only pans, at whatever zoom the user has set.
    function engageFollowAircraft(keepZoom) {
        followAircraft2D = true;
        if (filteredData.length && deltaLon) {
            const d = filteredData[Math.max(0, Math.min(currentIdx, filteredData.length - 1))];
            if (!keepZoom) {
                const spanDeg = FOLLOW_SPAN_KM / (111.32 * Math.max(0.2, Math.cos(d.lat * Math.PI / 180)));
                mapScale = Math.min(400, Math.max(0.06, deltaLon / spanDeg));
            }
            centerMapOnPlane2D(d);
        }
        bgNeedsUpdate = true;
        if (typeof updateFollowButton === 'function') updateFollowButton();
        if (filteredData.length && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
    }
    // Called by the pan/zoom handlers: stop following and surface the recenter button.
    function disengageFollowAircraft() {
        if (!followAircraft2D) return;
        followAircraft2D = false;
        if (typeof updateFollowButton === 'function') updateFollowButton();
    }

    // Projection works in LOGICAL css pixels; the renderers apply the DPR base transform.
    function getX(lon) { return ((wrapLon(lon) - plotMinLon) / deltaLon) * cssW; }
    function getY(lat) { return cssH - ((lat - plotMinLat) / deltaLat) * cssH; }

    // Geographic bounds currently visible (depends on pan/zoom). Used to draw the WHOLE world map
    // but only the parts on screen, so Africa etc. appear when you zoom out, with no perf hit when
    // zoomed into the flight.
    function getVisibleGeoBounds() {
        if (!cssW || !cssH || !deltaLon) return null;
        const x0 = (0 - mapOffsetX) / mapScale, x1 = (cssW - mapOffsetX) / mapScale;
        const y0 = (0 - mapOffsetY) / mapScale, y1 = (cssH - mapOffsetY) / mapScale;
        const lonAt = bx => plotMinLon + (bx / cssW) * deltaLon;
        const latAt = by => plotMinLat + ((cssH - by) / cssH) * deltaLat;
        return { minLon: lonAt(Math.min(x0, x1)), maxLon: lonAt(Math.max(x0, x1)),
                 minLat: latAt(Math.max(y0, y1)), maxLat: latAt(Math.min(y0, y1)) };
    }
    function isBoxInView(bbox, lonShift = 0) {
        if (!bbox) return true;
        const v = getVisibleGeoBounds(); if (!v) return true;
        const m = 3;
        return !(bbox[0] + lonShift > v.maxLon + m || bbox[2] + lonShift < v.minLon - m || bbox[1] > v.maxLat + m || bbox[3] < v.minLat - m);
    }

    // saffir-simpson bands, with everything below hurricane force left black so the categories
    // stand out on their own.
    function getHurricaneColorRGB(spd) {
        if (spd === null || spd === undefined || spd < 0) spd = 0;
        if (spd <= 63) return [0, 0, 0];
        if (spd <= 82) return [1, 1, 0.8];
        if (spd <= 95) return [1, 0.91, 0.46];
        if (spd <= 112) return [1, 0.76, 0.25];
        if (spd <= 136) return [1, 0.56, 0.13];
        return [1, 0.38, 0.38];
    }

    // continuous ramp over the whole speed range: cyan, green, yellow, red.
    function getSpdColorRGB(spd) {
        if (!spd || spd < 0) spd = 0;
        let r, g, b;
        if (spd < 50) { const f = spd / 50; r = 0; g = 255 * f; b = 255; }
        else if (spd < 80) { const f = (spd - 50) / 30; r = 0; g = 255; b = 255 - (255 * f); }
        else if (spd < 100) { const f = (spd - 80) / 20; r = 255 * f; g = 255; b = 0; }
        else if (spd < 130) { const f = (spd - 100) / 30; r = 255; g = 255 - (127 * f); b = 0; }
        else { const f = Math.min((spd - 130) / 30, 1); r = 255; g = 128 - (128 * f); b = 0; }
        return [r / 255, g / 255, b / 255];
    }

    function getBarbColorRGB(spd) {
        return barbColorSelect.value === 'hurricane' ? getHurricaneColorRGB(spd) : getSpdColorRGB(spd);
    }

    // 0-1 triple to the css color string for the canvas context.
    function rgbCss([r, g, b]) {
        return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
    }

    // the track carries its own color choice. 'temp' reads each sample against the rolling baseline
    // (warmer than baseline runs red, cooler runs blue, the neutral color where either reading is
    // missing); the rest follow whichever wind ramp the barbs are using.
    function getPathColorRGB(d, idx) {
        if (pathColorSelect.value === 'temp') {
            // the neutral end is a true gray, which contrasts with the light basemap (white would hide
            // most of the track, whose values stay close to the baseline). cooling runs to a violet-blue, a hue well
            // away from the light blue water, and the square-root ease makes a mild change of a fraction
            // of a degree already read as a color. full color is reached at a 3 degree difference.
            const t = d.tempr;
            const n = [0.42, 0.42, 0.42], mix = (to, f) => n.map((c, i) => c + (to[i] - c) * f);
            if (t === null || tempBaseline[idx] === null) return n;
            const delta = t - tempBaseline[idx];
            const f = Math.sqrt(Math.min(Math.abs(delta) / 3.0, 1));
            return delta > 0 ? mix([0.86, 0.1, 0.1], f) : mix([0.42, 0.12, 0.9], f);
        }
        return getBarbColorRGB(d.windSpd);
    }

    function getPathColorHex(d, idx) {
        return rgbCss(getPathColorRGB(d, idx));
    }

    function getBarbSpacingPx() {
        // Screen-px gap between barbs along the track. The zoomed-out cap sets density at
        // low zoom; zoomed in this converges to the same 8px floor.
        const zoom = Math.max(mapScale, 0.35);
        return Math.min(16, Math.max(8, 30 / zoom));
    }

    // Frames for the estimated-center marker's arms while paused, when nothing else repaints the
    // map. js/18-engine.js owns them while playing, where it also supplies the interpolated row.
    // stops whenever there are no arms to turn.
    let _stormSpinRaf = null;
    function stormSpinWanted() {
        return !isPlaying && showStormTrack && stormTrackPoints.length > 1
            && filteredData.length > 0
            && trackerModeSelect && trackerModeSelect.value === '2d'
            && typeof stormNow !== 'undefined' && stormNow && stormNow.windKt >= 34;
    }
    function stormSpinTick() {
        _stormSpinRaf = null;
        if (!stormSpinWanted()) return;
        // Through updateVisualComponents, not renderMapEngineFrame, so the plane keeps whichever row
        // the engine picked: under 8Hz smoothing that is an interpolated sub-sample position, and
        // repainting from filteredData[currentIdx] would snap it back to the raw sample. Passing
        // skipCharts with an unchanged idx leaves the HUD, storm badge and charts alone, so this is
        // the map and PFD only. It reschedules through renderMapEngineFrame's ensureStormSpin.
        updateVisualComponents(currentIdx, true);
    }
    function ensureStormSpin() {
        if (_stormSpinRaf === null && stormSpinWanted()) _stormSpinRaf = requestAnimationFrame(stormSpinTick);
    }

    // one tropical-cyclone map symbol at the context's current origin: spiral arms from tropical
    // storm strength up, a category-colored disc, and the category written inside (TD/TS/1-5).
    // an intensity with no category label draws as a plain disc. spin turns the arms alone, so a
    // rotating symbol does not tumble its letter, and the disc is symmetric anyway.
    function drawCycloneSymbol(col, lbl, windKt, r, ringCol, ringWidth, spin) {
        if (lbl && windKt >= 34) {
            ctx.save();
            if (spin) ctx.rotate(spin);
            ctx.strokeStyle = col; ctx.lineWidth = r * 0.5; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(0, -r * 0.9); ctx.quadraticCurveTo(r * 1.9, -r * 1.35, r * 1.55, r * 0.45); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, r * 0.9); ctx.quadraticCurveTo(-r * 1.9, r * 1.35, -r * 1.55, -r * 0.45); ctx.stroke();
            ctx.restore();
        }

        ctx.beginPath(); ctx.arc(0, 0, r, 0, 2 * Math.PI); ctx.fillStyle = col; ctx.fill();
        ctx.strokeStyle = ringCol; ctx.lineWidth = ringWidth; ctx.stroke();

        if (lbl) {
            // every category color carries this dark label legibly, the lighter ones included.
            ctx.font = '700 ' + (lbl.length > 1 ? r : r * 1.25) + 'px Inter, ui-sans-serif, sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillStyle = '#111827';
            ctx.fillText(lbl, 0, 0.5);
        }
    }

    // Best-track overlay for the storm the loaded mission belongs to (js/12b-recon-archive.js), spanning
    // its whole life, not just the flight's window. Drawn UNDER the flight track/plane so the flight
    // stays the visually dominant element; getX/getY project it exactly like everything else on this
    // map (they're linear in lon/lat, not tied to the flight's own bounds).
    function drawStormTrack2D() {
        if (!showStormTrack || stormTrackPoints.length < 2) return;
        ctx.save();
        ctx.lineWidth = 2 / mapScale; ctx.globalAlpha = 0.95; ctx.setLineDash([6 / mapScale, 4 / mapScale]);
        for (let i = 1; i < stormTrackPoints.length; i++) {
            const a = stormTrackPoints[i - 1], b = stormTrackPoints[i];
            ctx.beginPath(); ctx.strokeStyle = stormWindColor(b.windKt); ctx.moveTo(getX(a.lon), getY(a.lat)); ctx.lineTo(getX(b.lon), getY(b.lat)); ctx.stroke();
        }
        ctx.setLineDash([]); ctx.globalAlpha = 1.0;

        // the fixes, drawn slightly translucent so the basemap/satellite stays readable underneath.
        stormTrackPoints.forEach((p, i) => {
            const hovered = i === hoveredStormIdx;
            const col = stormWindColor(p.windKt), lbl = stormCatLabel(p.windKt);
            // an unknown intensity carries no arms and no letter, so it draws a size smaller.
            const r = lbl ? (hovered ? 8 : 6) : (hovered ? 6 : 4);
            ctx.save(); ctx.translate(getX(p.lon), getY(p.lat)); ctx.scale(1 / mapScale, 1 / mapScale);
            ctx.globalAlpha = hovered ? 1.0 : 0.9;
            drawCycloneSymbol(col, lbl, p.windKt, r, hovered ? '#ffffff' : 'rgba(0,0,0,0.85)', (lbl && hovered) ? 2 : 1.2, 0);
            ctx.restore();
        });

        // estimated storm center now (interpStormCenter, via updateStormNowMarker): the same symbol
        // moved smoothly along the track to the playback time and spun, drawn over the static fixes
        // with a sky-blue keyline, the accent the UI uses for the live element.
        if (typeof stormNow !== 'undefined' && stormNow) {
            const col = stormWindColor(stormNow.windKt), lbl = stormCatLabel(stormNow.windKt);
            // one revolution per 12s. canvas +y points down, so a negative angle reads
            // counterclockwise, the northern-hemisphere sense.
            const spin = (stormNow.lat < 0 ? 1 : -1) * (performance.now() / 12000) * 2 * Math.PI;
            ctx.save(); ctx.translate(getX(stormNow.lon), getY(stormNow.lat)); ctx.scale(1 / mapScale, 1 / mapScale);
            drawCycloneSymbol(col, lbl, stormNow.windKt, 8, '#38bdf8', 2, spin);
            ctx.restore();
        }
        ctx.restore();
    }

    // standard station-model barb: a shaft with 50 kt pennants, 10 kt full feathers and a 5 kt half
    // feather, speed rounded to the nearest 5 kt. the live barb at the plane (isDynamic) is drawn
    // larger and gets a heavy black underlay first, so it stays readable over any basemap.
    function drawWindBarbFrame(x, y, dir, spd, scale, isDynamic = false) {
        const strokeColor = rgbCss(getBarbColorRGB(spd));
        const mult = isDynamic ? 1.4 : 1;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(mult / scale, mult / scale);
        ctx.rotate((dir - 90) * Math.PI / 180);

        const drawShapes = () => {
            const shaftLength = 18, featherBase = 6, featherSpread = 0.85;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(shaftLength, 0); ctx.stroke();

            let k = Math.round(spd / 5) * 5, hx = shaftLength;
            const xa = Math.cos(60 * Math.PI / 180) * featherBase, ya = Math.sin(60 * Math.PI / 180) * featherBase;
            while (k >= 50) { ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx - xa, ya); ctx.lineTo(hx - (3 * featherSpread), 0); ctx.closePath(); ctx.fill(); ctx.stroke(); hx -= 4 * featherSpread; k -= 50; }
            while (k >= 10) { ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx - xa, ya); ctx.stroke(); hx -= 3 * featherSpread; k -= 10; }
            if (k >= 5) { ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx - xa / 2, ya / 2); ctx.stroke(); }
        };

        if (isDynamic) {
            ctx.strokeStyle = '#000000'; ctx.fillStyle = '#000000';
            ctx.lineWidth = 2.0; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
            drawShapes();
        }
        ctx.strokeStyle = strokeColor; ctx.fillStyle = strokeColor;
        ctx.lineWidth = 1.0; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
        drawShapes();
        ctx.restore();
    }
    
    // Sutherland-Hodgman ring clip against a lon/lat box in the plot's lon domain (shift applied
    // first). Zoomed in far, the raw world rings project to paths millions of device px across
    // and the rasterizer silently drops them whole, visible land included; clipping every ring
    // to a padded view box keeps path extents small. The pad puts the clip's artificial box-edge
    // segments (and their strokes) outside the visible area.
    function clipRingToBox(ring, shift, box) {
        let out = [];
        for (const c of ring) out.push([c[0] + shift, c[1]]);
        const planes = [[1, 0, box.minLon], [-1, 0, -box.maxLon], [0, 1, box.minLat], [0, -1, -box.maxLat]];
        for (const [a, b, k] of planes) {
            if (!out.length) return out;
            const inp = out; out = [];
            for (let i = 0; i < inp.length; i++) {
                const P = inp[i], Q = inp[(i + 1) % inp.length];
                const dP = a * P[0] + b * P[1] - k, dQ = a * Q[0] + b * Q[1] - k;
                if (dP >= 0) out.push(P);
                if ((dP >= 0) !== (dQ >= 0)) { const t = dP / (dP - dQ); out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]); }
            }
        }
        return out;
    }

    // Airfield codes come in by tier as the view tightens: majors and military from AIRPORT_MIN_SCALE,
    // every field from AIRPORT_ALL_SCALE. The home field ignores both and draws at any zoom, being
    // the reference every mission starts and ends at, and a medium field that no tier would show early.
    const AIRPORT_MIN_SCALE = 1;
    const AIRPORT_ALL_SCALE = 4;
    const AIRPORT_HOME_CODE = 'LAL';   // Lakeland Linder, the AOC's home field

    // City names come in by tier as the view tightens: majors from CITY_MAJOR_SCALE, the regional
    // (main-airport-sized) tier from CITY_ALL_SCALE.
    const CITY_MAJOR_SCALE = 0.7;
    const CITY_ALL_SCALE = 2.5;

    // Geometry clipping kicks in past this zoom; below it the raw paths are small enough for the
    // rasterizer and the draw stays byte-identical to the unclipped output.
    const MAP_CLIP_MIN_SCALE = 6;
    function mapClipBox() {
        if (mapScale <= MAP_CLIP_MIN_SCALE) return null;
        const v = getVisibleGeoBounds(); if (!v) return null;
        const padLon = (v.maxLon - v.minLon) * 0.5, padLat = (v.maxLat - v.minLat) * 0.5;
        return { minLon: v.minLon - padLon, maxLon: v.maxLon + padLon, minLat: v.minLat - padLat, maxLat: v.maxLat + padLat };
    }

    function renderBackground() {
        if (!bgCanvas.width || !bgCanvas.height) return;
        // basemap palette (ocean base fill here; land and lines below)
        bgCtx.setTransform(1, 0, 0, 1, 0, 0); bgCtx.fillStyle = '#d4e3f0'; bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
        bgCtx.save(); bgCtx.setTransform(DPR, 0, 0, DPR, 0, 0); bgCtx.translate(mapOffsetX, mapOffsetY); bgCtx.scale(mapScale, mapScale);

        const clipBox = mapClipBox();
        const xOf = lon => ((lon - plotMinLon) / deltaLon) * cssW;   // lon already in the plot domain
        const satSel2 = document.getElementById('satelliteSelect'); const isSatOn = satSel2 && satSel2.value !== 'none';
        const hasSatImage = satImageLoaded && isSatOn && satImage.width > 0;
        // At 100% the imagery is the only thing inside its footprint, so the basemap draws under it
        // and the opaque tiles cover it, for every drawImage branch below. Land outside the footprint
        // still draws, there being no imagery there to replace it. Below 100% the imagery draws first
        // and a translucent basemap over it, keeping coastlines readable against the tiles.
        const satHidesBasemap = hasSatImage && satTileOpacity >= 1;
        const drawSatImage = () => {
            bgCtx.globalAlpha = satTileOpacity;
            if (satImageBox) {
                const sMinLon = wrapLon(satImageBox.minLon), sMaxLon = wrapLon(satImageBox.maxLon);
                // At high zoom the full-box destination rect is blown up hundreds of times and
                // overflows the rasterizer, so draw only the visible slice via a source crop.
                // Skipped when the wrap puts the box across the lon-domain seam (order inverts);
                // the plain path below still handles that case.
                if (clipBox && sMinLon < sMaxLon) {
                    const iMinLon = Math.max(sMinLon, clipBox.minLon), iMaxLon = Math.min(sMaxLon, clipBox.maxLon);
                    const iMinLat = Math.max(satImageBox.minLat, clipBox.minLat), iMaxLat = Math.min(satImageBox.maxLat, clipBox.maxLat);
                    if (iMinLon < iMaxLon && iMinLat < iMaxLat) {
                        const fw = satImage.width / (sMaxLon - sMinLon), fh = satImage.height / (satImageBox.maxLat - satImageBox.minLat);
                        bgCtx.drawImage(satImage,
                            (iMinLon - sMinLon) * fw, (satImageBox.maxLat - iMaxLat) * fh, (iMaxLon - iMinLon) * fw, (iMaxLat - iMinLat) * fh,
                            xOf(iMinLon), getY(iMaxLat), xOf(iMaxLon) - xOf(iMinLon), getY(iMinLat) - getY(iMaxLat));
                    }
                } else {
                    const dx = getX(satImageBox.minLon), dy = getY(satImageBox.maxLat), dw = getX(satImageBox.maxLon) - getX(satImageBox.minLon), dh = getY(satImageBox.minLat) - getY(satImageBox.maxLat);
                    bgCtx.drawImage(satImage, dx, dy, dw, dh);
                }
            } else { bgCtx.drawImage(satImage, 0, 0, cssW, cssH); }
            bgCtx.globalAlpha = 1.0;
        };
        const drawLandFeatures = () => {
            if (mapFeatures.length === 0) return;
            // muted land over the ocean base, soft coastlines, and fainter internal (state) borders.
            // over satellite imagery the land goes translucent so the tiles still show through, unless
            // it is drawing underneath fully-opaque imagery, where the normal solid palette applies.
            const overSat = isSatOn && !satHidesBasemap;
            const landFill = overSat ? 'rgba(70,110,80,0.20)' : '#e4ebdd';
            const coastCol = overSat ? 'rgba(45,60,72,0.60)' : '#5e6f7c';
            const borderCol = overSat ? 'rgba(45,60,72,0.32)' : 'rgba(94,111,124,0.50)';
            bgCtx.fillStyle = landFill;
            const strokeFor = isState => { bgCtx.strokeStyle = isState ? borderCol : coastCol; bgCtx.lineWidth = (isState ? 1.0 : 1.5) / mapScale; };
            // Draw the whole world, cull off-screen, and repeat it shifted 360 degrees each way so a dateline-centered
            // or zoomed-out view shows continuous land instead of an empty seam. Projects with the
            // raw (unwrapped) x, wrapping would cancel the shift.
            const getXShift = (lon, shift) => xOf(lon + shift);
            // Clipped rings lose the data's repeated closing point, so close the subpath for the
            // stroke; the unclipped branch keeps the original untouched draw.
            const traceRing = (ring, shift) => {
                if (!clipBox) {
                    ring.forEach((coord, i) => { const x = getXShift(coord[0], shift); const y = getY(coord[1]); if (i === 0) bgCtx.moveTo(x, y); else bgCtx.lineTo(x, y); });
                    return;
                }
                const pts = clipRingToBox(ring, shift, clipBox);
                pts.forEach((p, i) => { const x = xOf(p[0]); const y = getY(p[1]); if (i === 0) bgCtx.moveTo(x, y); else bgCtx.lineTo(x, y); });
                if (pts.length) bgCtx.closePath();
            };
            for (const shift of [0, -360, 360]) {
                mapFeatures.forEach(feature => {
                    if (!isBoxInView(feature.properties.bbox, shift)) return;
                    const geom = feature.geometry; if (!geom) return;
                    const isState = feature.properties && feature.properties.isState === true;
                    strokeFor(isState);
                    if (geom.type === 'Polygon') {
                        bgCtx.beginPath(); geom.coordinates.forEach(ring => traceRing(ring, shift));
                        if (!isState) bgCtx.fill('evenodd'); bgCtx.stroke();
                    } else if (geom.type === 'MultiPolygon') {
                        geom.coordinates.forEach(poly => { bgCtx.beginPath(); poly.forEach(ring => traceRing(ring, shift));
                        if (!isState) bgCtx.fill('evenodd'); bgCtx.stroke(); });
                    }
                });
            }
        };
        // Airfields, over whatever the basemap ended up being. Zoom-gated, since 1,486 codes at
        // synoptic zoom is noise: home draws at any zoom, majors and military join early, and the
        // rest once the view is tight enough to place them. Drawn at a fixed screen size, in view only.
        const drawAirports = () => {
            if (!airports.length) return;
            const all = mapScale >= AIRPORT_ALL_SCALE, majors = mapScale >= AIRPORT_MIN_SCALE;
            const v = getVisibleGeoBounds(); if (!v) return;
            bgCtx.save();
            bgCtx.textAlign = 'left'; bgCtx.textBaseline = 'middle';
            bgCtx.lineWidth = 2.5 / mapScale; bgCtx.lineJoin = 'round';
            const r = 2.2 / mapScale, pad = 4 / mapScale;
            for (let i = 0; i < airports.length; i++) {
                const a = airports[i];
                const home = a.code === AIRPORT_HOME_CODE;
                if (!home && !all && (!majors || (!a.big && !a.mil))) continue;
                if (a.lon < v.minLon || a.lon > v.maxLon || a.lat < v.minLat || a.lat > v.maxLat) continue;
                const x = getX(a.lon), y = getY(a.lat);
                // home in the accent and a size up, since it is the reference every mission starts
                // and ends at; military in the accent too, civil in a neutral ink. All keylined so
                // they read over land, water and satellite imagery alike.
                const col = (home || a.mil) ? '#38bdf8' : '#1f2937';
                bgCtx.font = '600 ' + ((home ? 12 : 10) / mapScale) + 'px Inter, ui-sans-serif, sans-serif';
                bgCtx.beginPath(); bgCtx.arc(x, y, home ? r * 1.5 : r, 0, 2 * Math.PI);
                bgCtx.fillStyle = col; bgCtx.fill();
                bgCtx.strokeStyle = 'rgba(255,255,255,0.9)';
                bgCtx.stroke();
                bgCtx.strokeText(a.code, x + pad, y);
                bgCtx.fillStyle = col; bgCtx.fillText(a.code, x + pad, y);
            }
            bgCtx.restore();
        };
        // TDR 2D overlay: the picker's composited altitude layers for the current analysis,
        // above imagery and basemap, below the airfield codes. Same source-crop guard as the
        // satellite path, since a deep zoom otherwise overflows the rasterizer.
        const drawTdr2D = () => {
            if (typeof tdr2DImage === 'undefined' || !tdr2DImage || !tdr2DBox) return;
            bgCtx.globalAlpha = (typeof tdr2DOpacity !== 'undefined') ? tdr2DOpacity : 0.85;
            bgCtx.imageSmoothingEnabled = false;   // 2 km radar cells stay crisp cells, not smears
            const tMinLon = wrapLon(tdr2DBox.minLon), tMaxLon = wrapLon(tdr2DBox.maxLon);
            if (clipBox && tMinLon < tMaxLon) {
                const iMinLon = Math.max(tMinLon, clipBox.minLon), iMaxLon = Math.min(tMaxLon, clipBox.maxLon);
                const iMinLat = Math.max(tdr2DBox.minLat, clipBox.minLat), iMaxLat = Math.min(tdr2DBox.maxLat, clipBox.maxLat);
                if (iMinLon < iMaxLon && iMinLat < iMaxLat) {
                    const fw = tdr2DImage.width / (tMaxLon - tMinLon), fh = tdr2DImage.height / (tdr2DBox.maxLat - tdr2DBox.minLat);
                    bgCtx.drawImage(tdr2DImage,
                        (iMinLon - tMinLon) * fw, (tdr2DBox.maxLat - iMaxLat) * fh, (iMaxLon - iMinLon) * fw, (iMaxLat - iMinLat) * fh,
                        xOf(iMinLon), getY(iMaxLat), xOf(iMaxLon) - xOf(iMinLon), getY(iMinLat) - getY(iMaxLat));
                }
            } else {
                const dx = getX(tdr2DBox.minLon), dy = getY(tdr2DBox.maxLat), dw = getX(tdr2DBox.maxLon) - getX(tdr2DBox.minLon), dh = getY(tdr2DBox.minLat) - getY(tdr2DBox.maxLat);
                bgCtx.drawImage(tdr2DImage, dx, dy, dw, dh);
            }
            bgCtx.imageSmoothingEnabled = true;
            bgCtx.globalAlpha = 1.0;
        };
        // City names, a geographic reference under the airfield codes: majors from CITY_MAJOR_SCALE,
        // the regional (main-airport-sized) tier from CITY_ALL_SCALE. Muted ink and a lighter weight
        // than the airfield codes so the two layers read apart at a glance.
        const drawCities = () => {
            if (!cities.length || mapScale < CITY_MAJOR_SCALE) return;
            const all = mapScale >= CITY_ALL_SCALE;
            const v = getVisibleGeoBounds(); if (!v) return;
            bgCtx.save();
            bgCtx.textAlign = 'left'; bgCtx.textBaseline = 'middle';
            bgCtx.lineWidth = 2.5 / mapScale; bgCtx.lineJoin = 'round';
            const r = 1.6 / mapScale, pad = 3.5 / mapScale;
            const col = '#475569';
            const keyline = 'rgba(255,255,255,0.9)';
            for (let i = 0; i < cities.length; i++) {
                const c = cities[i];
                if (!all && !c.big) continue;
                if (c.lon < v.minLon || c.lon > v.maxLon || c.lat < v.minLat || c.lat > v.maxLat) continue;
                const x = getX(c.lon), y = getY(c.lat);
                bgCtx.font = '500 ' + ((c.big ? 10 : 9) / mapScale) + 'px Inter, ui-sans-serif, sans-serif';
                bgCtx.beginPath(); bgCtx.arc(x, y, r, 0, 2 * Math.PI);
                bgCtx.fillStyle = col; bgCtx.fill();
                bgCtx.strokeStyle = keyline;
                bgCtx.stroke();
                bgCtx.strokeText(c.name, x + pad, y);
                bgCtx.fillStyle = col; bgCtx.fillText(c.name, x + pad, y);
            }
            bgCtx.restore();
        };
        if (satHidesBasemap) { drawLandFeatures(); drawSatImage(); }
        else { if (hasSatImage) drawSatImage(); drawLandFeatures(); }
        drawTdr2D();
        drawCities();
        drawAirports();
        bgCtx.restore(); bgNeedsUpdate = false;
    }

    function renderMapEngineFrame(idx, visualRow) {
        if (!canvas.width || !canvas.height) return;
        // Follow mode keeps the plane centered every frame; recenter (and mark the background dirty
        // since the pan moved) before drawing.
        if (followAircraft2D && (visualRow || filteredData[idx])) { centerMapOnPlane2D(visualRow || filteredData[idx]); bgNeedsUpdate = true; }
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1.0; ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (bgNeedsUpdate) renderBackground();
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(bgCanvas, 0, 0);   // bgCanvas is already device-res
        // Base transform = devicePixelRatio, then the map pan/zoom. Everything below draws in logical px.
        ctx.save(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.translate(mapOffsetX, mapOffsetY); ctx.scale(mapScale, mapScale);

        drawStormTrack2D();

        // flight track drawn as the same uniform catmull-rom curve the plane center follows
        // (getInterpolatedRow), one cubic bezier per 1 Hz segment, so the plane is on the line through
        // turns. control points are computed in screen space; cp is a single reused object (setSeg
        // mutates it) so a long flight doesn't allocate per segment per frame.
        const _n = filteredData.length;
        const _gx = j => getX(filteredData[j < 0 ? 0 : (j > _n - 1 ? _n - 1 : j)].lon);
        const _gy = j => getY(filteredData[j < 0 ? 0 : (j > _n - 1 ? _n - 1 : j)].lat);
        const cp = { x1: 0, y1: 0, c1x: 0, c1y: 0, c2x: 0, c2y: 0, x2: 0, y2: 0 };
        const setSeg = (j, i) => {   // fills cp for the curve filteredData[j] -> filteredData[i]
            const p0x = _gx(j - 1), p0y = _gy(j - 1), p1x = _gx(j), p1y = _gy(j);
            const p2x = _gx(i), p2y = _gy(i), p3x = _gx(i + 1), p3y = _gy(i + 1);
            cp.x1 = p1x; cp.y1 = p1y; cp.x2 = p2x; cp.y2 = p2y;
            cp.c1x = p1x + (p2x - p0x) / 6; cp.c1y = p1y + (p2y - p0y) / 6;
            cp.c2x = p2x - (p3x - p1x) / 6; cp.c2y = p2y - (p3y - p1y) / 6;
        };

        ctx.lineWidth = 2.5/mapScale; ctx.globalAlpha = 0.8;
        // `anchor` is the last sample actually drawn, and a skip must leave it put, so skipped
        // distance accumulates and the next draw spans from the last drawn point. At 1 Hz consecutive
        // samples are far under a pixel apart, so the anchor is what lets any segment clear the
        // threshold. The threshold is in on-screen px, bounding the drawn segment count by the
        // track's pixel length rather than the sample count.
        let anchor = 0;
        for (let i = 1; i <= idx; i++) {
            setSeg(anchor, i);
            if (i !== idx && Math.abs(cp.x2 - cp.x1) * mapScale < 1 && Math.abs(cp.y2 - cp.y1) * mapScale < 1) continue;
            ctx.beginPath(); ctx.strokeStyle = getPathColorHex(filteredData[i], i);
            ctx.moveTo(cp.x1, cp.y1); ctx.bezierCurveTo(cp.c1x, cp.c1y, cp.c2x, cp.c2y, cp.x2, cp.y2); ctx.stroke();
            anchor = i;
        }

        // Future (not-yet-flown) track, faint grey, same smooth curve. Normally one continuous path, but
        // zoomed in far that single path spans a device-pixel extent the rasterizer drops whole (the same
        // failure the polygon clip fixes), so past the clip threshold stroke it per on-screen segment.
        ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.5/mapScale; ctx.globalAlpha = 0.3;
        const clipHi = mapScale > MAP_CLIP_MIN_SCALE;
        const onScreen = (x, y) => { const sx = mapOffsetX + mapScale * x, sy = mapOffsetY + mapScale * y; return sx > -cssW && sx < 2 * cssW && sy > -cssH && sy < 2 * cssH; };
        if (clipHi) {
            for (let i = idx + 1; i < filteredData.length; i++) {
                setSeg(i - 1, i);
                if (onScreen(cp.x2, cp.y2) || onScreen(cp.x1, cp.y1)) { ctx.beginPath(); ctx.moveTo(cp.x1, cp.y1); ctx.bezierCurveTo(cp.c1x, cp.c1y, cp.c2x, cp.c2y, cp.x2, cp.y2); ctx.stroke(); }
            }
        } else {
            ctx.beginPath(); let started = false;
            for (let i = idx + 1; i < filteredData.length; i++) {
                setSeg(i - 1, i);
                if (!started) { ctx.moveTo(cp.x1, cp.y1); started = true; }
                ctx.bezierCurveTo(cp.c1x, cp.c1y, cp.c2x, cp.c2y, cp.x2, cp.y2);
            }
            if (started) ctx.stroke();
        }
        ctx.globalAlpha = 1.0;

        const targetSpacing = getBarbSpacingPx();
        let lastBarbIdx = -1;
        let lastBarbX = null;
        let lastBarbY = null;
        for (let i = 0; i <= idx; i++) {
            const d = filteredData[i];
            if (d.windDir === null || d.windSpd === null) continue;
            if (lastBarbIdx < 0) {
                drawWindBarbFrame(getX(d.lon), getY(d.lat), d.windDir, d.windSpd, mapScale);
                lastBarbIdx = i;
                lastBarbX = getX(d.lon);
                lastBarbY = getY(d.lat);
                continue;
            }
            const x = getX(d.lon), y = getY(d.lat);
            const distPx = Math.hypot((x - lastBarbX) * mapScale, (y - lastBarbY) * mapScale);
            if (distPx >= targetSpacing) {
                drawWindBarbFrame(x, y, d.windDir, d.windSpd, mapScale);
                lastBarbIdx = i;
                lastBarbX = x;
                lastBarbY = y;
            }
        }
        if (idx >= 0 && filteredData[idx] && filteredData[idx].windDir !== null && filteredData[idx].windSpd !== null && lastBarbIdx !== idx) {
            const d = filteredData[idx]; drawWindBarbFrame(getX(d.lon), getY(d.lat), d.windDir, d.windSpd, mapScale);
        }

        let dPlane = visualRow || filteredData[idx];
        if (dPlane) { 
            const d = dPlane; ctx.save(); ctx.translate(getX(d.lon), getY(d.lat)); ctx.scale(1/mapScale, 1/mapScale); 
            // the aircraft grows with zoom until its longest side (about 56 glyph units at the 0.15
            // glyph scale below) reaches 25 px and stays that size past it, so the wind barb at its
            // nose stays the main thing to read
            const zoomFactor = Math.min(25 / (56 * 0.15), Math.max(1, Math.pow(mapScale, 0.6)));
            if (document.getElementById('simpleTrackerIcon').checked) {
                // a dark dot with a white rim, which reads on the light map and over imagery
                ctx.beginPath(); ctx.arc(0, 0, 3 * zoomFactor, 0, 2 * Math.PI); ctx.fillStyle = '#1f2937'; ctx.fill(); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5 * zoomFactor; ctx.stroke();
            } else {
                const planeScale = 0.15 * zoomFactor; let t_th = d.th ?? 0; let t_track = d.gTrack ?? 0;
                // ground-track (blue) and true-heading (yellow) arrows ahead of the plane, the
                // same pair the 3D tracker flies: translucent so the dynamic wind barb stays
                // readable through them, the heading arrow nesting inside the track arrow
                // whenever the two agree
                const arrow2D = (deg, color, s1, lw) => {
                    ctx.save(); ctx.rotate((deg - 90) * Math.PI / 180); ctx.globalAlpha = 0.55;
                    ctx.beginPath(); ctx.moveTo(14 * zoomFactor, 0); ctx.lineTo(s1 * zoomFactor, 0);
                    ctx.strokeStyle = color; ctx.lineWidth = lw * zoomFactor; ctx.stroke();
                    ctx.beginPath(); ctx.moveTo((s1 + 6) * zoomFactor, 0);
                    ctx.lineTo(s1 * zoomFactor, -2.4 * zoomFactor); ctx.lineTo(s1 * zoomFactor, 2.4 * zoomFactor);
                    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
                    ctx.restore();
                };
                arrow2D(t_track, '#3da5ff', 25, 2);
                arrow2D(t_th, '#ffd400', 22, 1.6);
                ctx.save(); ctx.rotate((t_th - 90) * Math.PI/180); ctx.scale(planeScale, planeScale); (isGulfstreamFlight() ? drawGulfstreamIV : drawP3Orion)(ctx); ctx.restore();
            }
            ctx.restore(); 

            if (d.windDir !== null && d.windSpd !== null) {
                let headOffset = (d.th !== null ? d.th : (d.gTrack || 0)) * (Math.PI / 180);
                // are just off the glyph's nose tip (glyph nose is at ~x=25 in its local frame, so
                // the tip in the scaled frame tracks planeScale); the barb itself keeps its own
                // size (drawWindBarbFrame's isDynamic scale is independent of the glyph scale).
                const noseDist = 3.75 * zoomFactor / mapScale; let noseX = getX(d.lon) + Math.sin(headOffset) * noseDist; let noseY = getY(d.lat) - Math.cos(headOffset) * noseDist;
                drawWindBarbFrame(noseX, noseY, d.windDir, d.windSpd, mapScale, true);
            }
        }

        customMarkers.forEach(marker => {
            if (marker.idx <= idx && filteredData[marker.idx]) {
                const mx = getX(filteredData[marker.idx].lon); const my = getY(filteredData[marker.idx].lat);
                ctx.save(); ctx.translate(mx, my); ctx.scale(1/mapScale, 1/mapScale); ctx.beginPath(); ctx.arc(0, 0, 8, 0, 2 * Math.PI); ctx.fillStyle = marker.color; ctx.fill(); ctx.strokeStyle = '#000000'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
            }
        });

        // Measure shapes draw in screen pixels, so lines, points, and labels keep one size at every zoom.
        const measurePt = (p) => ({ x: getX(p.lon) * mapScale + mapOffsetX, y: getY(p.lat) * mapScale + mapOffsetY });
        const measureBounds = (type, P) => {
            const r = type === 'circle' ? Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y) : 0, Q = type === 'circle' ? [P[0]] : P;
            const xs = Q.map(p => p.x), ys = Q.map(p => p.y);
            return { minX: Math.min(...xs) - r, maxX: Math.max(...xs) + r, minY: Math.min(...ys) - r, maxY: Math.max(...ys) + r };
        };
        // a light card of name and value rows. place gets the card's size and returns its top left
        // corner, which is then held inside the map.
        const drawMeasureCard = (rows, place) => {
            ctx.font = '600 11px "Nunito Sans", "Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif'; ctx.textBaseline = 'middle'; ctx.setLineDash([]);
            const nameW = Math.max(...rows.map(r => ctx.measureText(r[0]).width)), valueW = Math.max(...rows.map(r => ctx.measureText(r[1]).width));
            const w = Math.ceil(nameW + valueW + 26), h = rows.length * 15 + 8, at = place(w, h);
            const x = Math.round(Math.max(4, Math.min(cssW - w - 4, at.x))), y = Math.round(Math.max(4, Math.min(cssH - h - 4, at.y)));
            ctx.beginPath(); ctx.rect(x + 0.5, y + 0.5, w, h);
            ctx.fillStyle = 'rgba(236, 236, 236, 0.95)'; ctx.fill(); ctx.strokeStyle = '#858585'; ctx.lineWidth = 1; ctx.stroke();
            rows.forEach((r, i) => {
                const ty = y + 12 + i * 15;
                ctx.textAlign = 'left'; ctx.fillStyle = '#555555'; ctx.fillText(r[0], x + 8, ty);
                ctx.textAlign = 'right'; ctx.fillStyle = '#1b1b1b'; ctx.fillText(r[1], x + w - 8, ty);
            });
        };
        const MEASURE_BLUE = '#0369a1';
        // a white casing under the blue keeps the line readable over satellite imagery and radar
        const strokeMeasure = (path, dash) => {
            ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash([]);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'; ctx.lineWidth = 5; ctx.stroke(path);
            ctx.setLineDash(dash || []); ctx.strokeStyle = MEASURE_BLUE; ctx.lineWidth = 2.5; ctx.stroke(path);
        };
        const drawMeasureDot = (p, r) => {
            ctx.setLineDash([]); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
            ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.strokeStyle = MEASURE_BLUE; ctx.lineWidth = 2; ctx.stroke();
        };
        const drawMeasureShape = (type, pts, hovered) => {
            const P = pts.map(measurePt), outline = new Path2D();
            if (type === 'circle') outline.arc(P[0].x, P[0].y, Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y), 0, 2 * Math.PI);
            else if (type === 'rectangle') outline.rect(Math.min(P[0].x, P[1].x), Math.min(P[0].y, P[1].y), Math.abs(P[1].x - P[0].x), Math.abs(P[1].y - P[0].y));
            else { P.forEach(p => outline.lineTo(p.x, p.y)); if (P.length > 2) outline.closePath(); }
            if (type !== 'polygon' || P.length > 2) { ctx.fillStyle = hovered ? 'rgba(3, 105, 161, 0.28)' : 'rgba(3, 105, 161, 0.14)'; ctx.fill(outline); }
            strokeMeasure(outline);
            if (type === 'circle') { const radius = new Path2D(); radius.moveTo(P[0].x, P[0].y); radius.lineTo(P[1].x, P[1].y); strokeMeasure(radius, [5, 5]); drawMeasureDot(P[0], 3.5); }
            else if (type === 'polygon') P.forEach(p => drawMeasureDot(p, 4));
        };
        // a finished shape's card goes centered under it, or above it when the map ends there
        const drawMeasureLabel = (shape, hovered) => {
            const b = measureBounds(shape.type, shape.points.map(measurePt));
            if (b.maxX < 0 || b.minX > cssW || b.maxY < 0 || b.minY > cssH) return;
            const rows = measureRows(shape.type, shape.points);
            drawMeasureCard(hovered ? rows : rows.slice(0, 2), (w, h) => ({
                x: (b.minX + b.maxX - w) / 2, y: b.maxY + 10 + h > cssH - 4 ? b.minY - 10 - h : b.maxY + 10
            }));
        };
        // the shape being drawn follows the cursor from its last point
        const drawActiveMeasure = () => {
            const pts = measurePointsGeo, open = measureShape === 'polygon' || measureShape === 'line';
            const live = liveMouseGeo && measurePt(liveMouseGeo), closing = !!live && measureClosesAt(live.x, live.y);
            const end = closing ? pts[0] : liveMouseGeo, all = end && !closing ? [...pts, end] : pts;
            if (!open) { if (all.length === 2) drawMeasureShape(measureShape, all, false); else drawMeasureDot(measurePt(pts[0]), 4); }
            else {
                const P = all.map(measurePt), path = new Path2D(); P.forEach(p => path.lineTo(p.x, p.y)); if (closing) path.closePath();
                if (P.length > 2) {
                    ctx.fillStyle = 'rgba(3, 105, 161, 0.14)'; ctx.fill(path);
                    if (!closing) { ctx.setLineDash([4, 5]); ctx.strokeStyle = MEASURE_BLUE; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(P[P.length - 1].x, P[P.length - 1].y); ctx.lineTo(P[0].x, P[0].y); ctx.stroke(); }
                }
                strokeMeasure(path);
                pts.forEach((p, i) => drawMeasureDot(measurePt(p), i === 0 && pts.length >= 3 ? (closing ? 8 : 6) : 4));
            }
            if (!live || (all.length < 2 && !closing)) return;
            let rows = measureRows(open ? 'polygon' : measureShape, all);
            if (open && all.length > 2) {
                const last = pts[pts.length - 1], seg = getDistanceNM(last.lat, last.lon, end.lat, end.lon);
                rows = [['Segment', seg.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' NM'], ...rows.filter(r => r[0] !== 'Size')];
            }
            // the card goes on the far side of the cursor from the last point, clear of the line
            const from = measurePt(pts[pts.length - 1]);
            drawMeasureCard(rows, (w, h) => ({ x: live.x >= from.x ? live.x + 16 : live.x - 16 - w, y: live.y >= from.y ? live.y + 16 : live.y - 16 - h }));
        };
        if (drawnShapes.length > 0 || measurePointsGeo.length > 0) {
            ctx.save(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
            drawnShapes.forEach((shape, i) => drawMeasureShape(shape.type, shape.points, i === hoveredShapeIndex));
            drawnShapes.forEach((shape, i) => { if (i !== hoveredShapeIndex) drawMeasureLabel(shape, false); });
            if (drawnShapes[hoveredShapeIndex]) drawMeasureLabel(drawnShapes[hoveredShapeIndex], true);
            if (measurePointsGeo.length > 0) drawActiveMeasure();
            ctx.restore();
        }
        // TDR cross-section pick feedback (endpoint dots + dashed line, js/07d-tdr.js), drawn in
        // the same map-transformed space as the measure shapes.
        if (typeof drawTdrSliceOverlay === 'function') drawTdrSliceOverlay();

        ctx.restore();
        // Every repaint re-arms the spin, so pausing, loading a storm, or switching back to 2D picks
        // it up without any of them knowing about it, and the loop schedules its next frame from here.
        ensureStormSpin();
    }

