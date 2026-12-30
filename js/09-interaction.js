/* Mission Visualizer, menus, measure, timeline sliding, keyboard, canvas input
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order. */

    function toggleMenu(event, menuId) { 
        event.stopPropagation(); 
        document.querySelectorAll('.dropdown-menu').forEach(m => { 
            if(m.id !== menuId) {
                m.classList.remove('show');
                const card = m.closest('.bg-panel');
                if(card) card.classList.remove('elevated-card');
            } 
        }); 
        
        const menu = document.getElementById(menuId);
        menu.classList.toggle('show'); 
        
        const parentCard = menu.closest('.bg-panel');
        if (parentCard) {
            if (menu.classList.contains('show')) parentCard.classList.add('elevated-card');
            else parentCard.classList.remove('elevated-card');
        }
    }
    
    window.onclick = function(event) { 
        if (!event.target.matches('.add-btn') && !event.target.matches('.dropdown-menu *')) {
            document.querySelectorAll('.dropdown-menu').forEach(menu => { 
                menu.classList.remove('show'); 
                const card = menu.closest('.bg-panel');
                if (card) card.classList.remove('elevated-card');
            }); 
        }
    };

    // A leftover text selection clears on the next press anywhere, so clicking selected text
    // (or anything else) unselects it. Text fields keep their native selection behavior.
    document.addEventListener('mousedown', (e) => {
        if (e.target && e.target.closest && e.target.closest('input, textarea')) return;
        const sel = window.getSelection && window.getSelection();
        if (sel && !sel.isCollapsed) sel.removeAllRanges();
    });

    function resetChartScale(chartId) { const c = (chartId === 'masterChart') ? masterChartInstance : (customCharts[chartId] || (typeof extraMasterCharts !== 'undefined' ? extraMasterCharts[chartId] : null)); if (c) { try { c.resetZoom(); } catch(e){} c.draw(); } }

    document.getElementById('measureShapeSelect').addEventListener('change', (e) => { measureShape = e.target.value; measurePointsGeo = []; liveMouseGeo = null; updateMeasureUI(); if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); });

    function updateMeasureUI() {
        const hasPoints = measurePointsGeo.length > 0 || drawnShapes.length > 0; 
        const showPopout = isMeasuring || hasPoints;
        document.getElementById('measureBtn').classList.toggle('measuring', isMeasuring);
        document.getElementById('measureGroup').style.display = showPopout ? 'flex' : 'none';
        document.getElementById('measureShapeSelect').style.display = isMeasuring ? 'inline-block' : 'none';
        const stopBtn = document.getElementById('stopMeasureBtn'); if (stopBtn) stopBtn.style.display = isMeasuring ? 'inline-block' : 'none';
        document.getElementById('clearMeasureBtn').style.display = hasPoints ? 'inline-block' : 'none';
        canvas.style.cursor = isMeasuring ? 'crosshair' : '';
        const hintEl = document.getElementById('measureHint');
        hintEl.textContent = isMeasuring ? measureHintText() : (drawnShapes.length > 0 ? 'Drag a shape to move it' : '');
        hintEl.style.display = hintEl.textContent ? 'block' : 'none';
    }
    // the next step for the picked shape, from how many points are down
    function measureHintText() {
        const n = measurePointsGeo.length;
        if (filteredData.length === 0) return 'Load a flight to start measuring';
        if (measureShape === 'line') return n ? 'Click the end point' : 'Click the start point';
        if (measureShape === 'circle') return n ? 'Click the edge' : 'Click the center';
        if (measureShape === 'rectangle') return n ? 'Click the opposite corner' : 'Click one corner';
        if (n < 2) return n ? 'Click the next point' : 'Click to add points around the area';
        return n === 2 ? 'Keep adding points, or press Enter to keep the line' : 'Click the first point, double-click, or press Enter to finish';
    }

    // The header button only starts (or toggles) measuring and keeps its "Measure" label,
    // turning black while the tool is on; the popout's red Stop Measuring button is the stop control.
    function stopMeasuringState() {
        commitActivePolygon();  // keeps a shape with two or more points and drops a lone first point
        isMeasuring = false; liveMouseGeo = null; hoveredShapeIndex = -1;
        updateMeasureUI();
    }

    // Ends the shape from a click, double-click, or Enter. the time lets the double-click handler
    // tell the tail of this gesture from a fresh double-click on the map.
    function finishMeasureShape() { stopMeasuringState(); measureFinishedAt = performance.now(); }

    document.getElementById('measureBtn').addEventListener('click', () => {
        const wasMeasuring = isMeasuring;
        isMeasuring = !isMeasuring;
        if (isMeasuring) { measurePointsGeo = []; }
        else { if (wasMeasuring) commitActivePolygon(); liveMouseGeo = null; }
        updateMeasureUI(); if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
    });

    const stopMeasureBtn = document.getElementById('stopMeasureBtn');
    if (stopMeasureBtn) stopMeasureBtn.addEventListener('click', () => {
        stopMeasuringState();
        if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
    });

    document.getElementById('clearMeasureBtn').addEventListener('click', () => {
        measurePointsGeo = []; drawnShapes = []; 
        isDraggingShape = false; draggingShapeIndex = -1; hoveredShapeIndex = -1;
        updateMeasureUI(); 
        if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); 
    });

    // Seek pump for scrubbing: always seek the video to the newest drag position the moment the
    // previous seek completes, so the picture tracks the drag as fast as the decoder allows
    // instead of updating in sparse bursts. 'seeked' can be silently skipped on an interrupted
    // seek, so a timeout keeps the pump alive.
    let scrubSeekTarget = null, scrubSeekBusy = false;
    function pumpScrubSeek(vt) {
        scrubSeekTarget = vt;
        if (scrubSeekBusy) return;
        const step = () => {
            if (scrubSeekTarget == null || !videoLoaded) { scrubSeekBusy = false; return; }
            scrubSeekBusy = true;
            const t = scrubSeekTarget; scrubSeekTarget = null;
            let done = false;
            const go = () => { if (done) return; done = true; video.removeEventListener('seeked', go); step(); };
            video.addEventListener('seeked', go, { once: true });
            setTimeout(go, 400);
            video.currentTime = t;
        };
        step();
    }

    timelineSlider.addEventListener('mousedown', () => { if (typeof syncLockActive === 'function' && syncLockActive()) return; isScrubbing = true; wasPlayingBeforeScrub = isPlaying; if (isPlaying) { isPlaying = false; if (videoLoaded) video.pause(); } });
    timelineSlider.addEventListener('touchstart', () => { if (typeof syncLockActive === 'function' && syncLockActive()) return; isScrubbing = true; wasPlayingBeforeScrub = isPlaying; if (isPlaying) { isPlaying = false; if (videoLoaded) video.pause(); } }, {passive: true});

    // only treat a click as a slide if it is inside the chart's plotting area.
    // The legend strip above chartArea acts as the per-variable filter toggles, so
    // clicking a variable there must NOT jump the playhead (start a drag).
    const pointInChartPlotArea = (chart, xPixel, yPixel) => {
        const a = chart.chartArea; if (!a) return false;
        return xPixel >= a.left && xPixel <= a.right && yPixel >= a.top && yPixel <= a.bottom;
    };

    window.addEventListener('mousedown', (e) => {
        if (e.target.tagName === 'CANVAS') {
            if (typeof syncLockActive === 'function' && syncLockActive()) return;
            const chart = Chart.getChart(e.target);
            if (chart && chart.scales && chart.scales.x && filteredData.length > 0) {
                const rect = e.target.getBoundingClientRect(); const xPixel = e.clientX - rect.left; const yPixel = e.clientY - rect.top;
                if (!pointInChartPlotArea(chart, xPixel, yPixel)) return;
                isScrubbing = true; activeScrubChart = chart; wasPlayingBeforeScrub = isPlaying; if (isPlaying) { isPlaying = false; if (videoLoaded) video.pause(); }
                let clickedIdx = Math.round(chart.scales.x.getValueForPixel(xPixel)); clickedIdx = Math.max(0, Math.min(filteredData.length - 1, clickedIdx));
                if (clickedIdx !== currentIdx) { currentIdx = clickedIdx; if (videoLoaded) pumpScrubSeek(Math.max(0, filteredData[currentIdx].absSeconds - videoStartSeconds)); updateVisualComponents(currentIdx, true); }
            }
        }
    });

    window.addEventListener('touchstart', (e) => {
        if (e.target.tagName === 'CANVAS') {
            if (typeof syncLockActive === 'function' && syncLockActive()) return;
            const chart = Chart.getChart(e.target);
            if (chart && chart.scales && chart.scales.x && filteredData.length > 0) {
                const rect = e.target.getBoundingClientRect(); const xPixel = e.touches[0].clientX - rect.left; const yPixel = e.touches[0].clientY - rect.top;
                if (!pointInChartPlotArea(chart, xPixel, yPixel)) return;
                isScrubbing = true; activeScrubChart = chart; wasPlayingBeforeScrub = isPlaying; if (isPlaying) { isPlaying = false; if (videoLoaded) video.pause(); }
                let clickedIdx = Math.round(chart.scales.x.getValueForPixel(xPixel)); clickedIdx = Math.max(0, Math.min(filteredData.length - 1, clickedIdx));
                if (clickedIdx !== currentIdx) { currentIdx = clickedIdx; if (videoLoaded) pumpScrubSeek(Math.max(0, filteredData[currentIdx].absSeconds - videoStartSeconds)); updateVisualComponents(currentIdx, true); }
            }
        }
    }, {passive: true});

    const handleChartDrag = (clientX) => {
        if (isScrubbing && activeScrubChart && filteredData.length > 0) {
            const rect = activeScrubChart.canvas.getBoundingClientRect(); const xPixel = clientX - rect.left;
            let dragIdx = Math.round(activeScrubChart.scales.x.getValueForPixel(xPixel)); dragIdx = Math.max(0, Math.min(filteredData.length - 1, dragIdx));
            if (dragIdx !== currentIdx) {
                currentIdx = dragIdx;
                if (videoLoaded) {
                    let targetVideoTime = filteredData[currentIdx].absSeconds - videoStartSeconds;
                    if (targetVideoTime < 0) targetVideoTime = 0; if (video.duration && targetVideoTime > video.duration) targetVideoTime = video.duration;
                    pumpScrubSeek(targetVideoTime);
                }
                if (!scrubDebounceTimer) { requestAnimationFrame(() => { updateVisualComponents(currentIdx, true); scrubDebounceTimer = null; }); scrubDebounceTimer = true; }
            }
        }
    };

    window.addEventListener('mousemove', (e) => { if (isScrubbing && activeScrubChart) handleChartDrag(e.clientX); });
    window.addEventListener('touchmove', (e) => { if (isScrubbing && activeScrubChart) handleChartDrag(e.touches[0].clientX); }, {passive: true});

    const commitScrub = () => {
        if(isScrubbing) {
            isScrubbing = false; activeScrubChart = null;
            if (videoLoaded && filteredData[currentIdx]) {
                let targetVT = Math.max(0, filteredData[currentIdx].absSeconds - videoStartSeconds);
                if (video.duration) targetVT = Math.min(targetVT, video.duration);
                pumpScrubSeek(targetVT);
                scheduleOcrRecheck();
            }
            if (wasPlayingBeforeScrub) { isPlaying = true; if (videoLoaded && speeds[currentSpeedIdx] <= nativePlaybackCeiling) video.play().catch(e=>{}); lastTickTime = performance.now(); masterSyncEngineTick(); }
            updateVisualComponents(currentIdx, false);
        }
    };
    window.addEventListener('mouseup', commitScrub); window.addEventListener('touchend', commitScrub);

    timelineSlider.addEventListener('input', function(e) {
        if (filteredData.length === 0) return;
        if (typeof syncLockActive === 'function' && syncLockActive()) { e.target.value = currentIdx; return; }
        currentIdx = parseInt(e.target.value, 10);
        if (!scrubDebounceTimer) { requestAnimationFrame(() => { updateVisualComponents(currentIdx, true); scrubDebounceTimer = null; }); scrubDebounceTimer = true; }
        if (videoLoaded && filteredData[currentIdx]) { let targetVT = Math.max(0, filteredData[currentIdx].absSeconds - videoStartSeconds); if (video.duration) targetVT = Math.min(targetVT, video.duration); pumpScrubSeek(targetVT); }
    });
    
    // holding an arrow key scrubs by elapsed time, once per drawn frame: after a short pause it starts
    // at 30 rows a second and speeds up to 1500, and a slow frame (a heavy radar draw) moves no more
    // than 100 ms of that pace, so the playhead never leaps past a leg while the radar draws
    let arrowHold = null;
    function arrowStep(n) {
        if (typeof syncLockActive === 'function' && syncLockActive()) return;
        const newIdx = Math.max(0, Math.min(filteredData.length - 1, currentIdx + n));
        if (newIdx === currentIdx) return;
        currentIdx = newIdx;
        if (videoLoaded) { video.currentTime = Math.max(0, filteredData[currentIdx].absSeconds - videoStartSeconds); scheduleOcrRecheck(); }
        updateVisualComponents(currentIdx);
    }
    function arrowHoldTick(now) {
        const h = arrowHold;
        if (!h || !filteredData.length) return;
        const dt = Math.min(now - h.last, 100) / 1000;
        h.last = now;
        const held = (now - h.start) / 1000 - 0.3;
        if (held > 0) {
            const rate = 30 * Math.min(50, 1 + held * 30);
            h.carry += rate * dt;
            const n = Math.floor(h.carry);
            if (n) { h.carry -= n; arrowStep(h.dir * n); }
        }
        requestAnimationFrame(arrowHoldTick);
    }
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isMeasuring) { stopMeasuringState(); if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); return; }
        // the default is prevented so Enter cannot also press the focused Measure button
        if (e.key === 'Enter' && isMeasuring && measurePointsGeo.length >= 2 && e.target.tagName !== 'INPUT') { e.preventDefault(); finishMeasureShape(); renderMapEngineFrame(currentIdx, filteredData[currentIdx]); return; }
        if (!filteredData || filteredData.length === 0) return; if (e.target.tagName === 'INPUT' && (e.target.type === 'text' || e.target.type === 'number')) return;
        // Space = play/pause. Skipped when a button/select/checkbox has focus, space already
        // activates those natively and hijacking it would double-fire (a focused range slider is
        // fine though: space is a no-op there, and slide-then-space is a common flow).
        if (e.code === 'Space' && !/SELECT|BUTTON|TEXTAREA/.test(e.target.tagName)
            && !(e.target.tagName === 'INPUT' && /checkbox|radio/.test(e.target.type))) {
            e.preventDefault(); if (!playPauseBtn.disabled) playPauseBtn.click(); return;
        }
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            if (typeof syncLockActive === 'function' && syncLockActive()) { e.preventDefault(); return; }   // no scrubbing until the MMR sync commits
            // Shift+arrow = jump 10 flight-minutes (same step as the satellite scan buttons).
            if (e.shiftKey) { e.preventDefault(); skipFlightMinutes(e.key === 'ArrowRight' ? 10 : -10); return; }
            e.preventDefault();
            if (e.repeat) return;   // a held key moves in arrowHoldTick, once per drawn frame
            const dir = e.key === 'ArrowRight' ? 1 : -1;
            arrowStep(dir);
            arrowHold = { dir, start: performance.now(), last: performance.now(), carry: 0 };
            requestAnimationFrame(arrowHoldTick);
        }
    });
    const arrowHoldEnd = () => { arrowHold = null; };
    document.addEventListener('keyup', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') arrowHoldEnd(); });
    window.addEventListener('blur', arrowHoldEnd);

    // Reset the 2D view = re-engage follow (zoom in and re-center on the aircraft). Called on a
    // double-click on the map, and on a new flight or time window.
    function resetMapView() { engageFollowAircraft(); }

    // The recenter button surfaces once the user has moved off the aircraft: in 2D on a pan or zoom,
    // in 3D on a pan away from the orbit target. Each mode keeps a follow flag that its own handlers
    // clear, and calls this when one flips.
    // while the radar view is parked in 3D (js/07d-tdr.js), the same button reads Recenter on TDR, stays
    // up, and returns to the zoomed-out view over the radar.
    function updateFollowButton() {
        const btn = document.getElementById('recenterPlaneBtn');
        if (!btn) return;
        if (filteredData.length === 0) { btn.style.display = 'none'; return; }
        const tdrView = trackerModeSelect.value === '3d' && typeof tdrCamFixed !== 'undefined' && tdrCamFixed;
        const label = tdrView ? 'Recenter on TDR' : 'Recenter on Aircraft';
        if (btn.textContent !== label) {
            btn.textContent = label;
            btn.title = tdrView ? 'Go back to the zoomed-out view over the radar' : 'Re-center the map on the aircraft and keep following it';
        }
        const show = tdrView || (trackerModeSelect.value === '3d' ? !followAircraft3D : !followAircraft2D);
        btn.style.display = show ? '' : 'none';
    }
    const recenterBtn = document.getElementById('recenterPlaneBtn');
    if (recenterBtn) recenterBtn.addEventListener('click', () => {
        if (trackerModeSelect.value === '3d') {
            if (typeof tdrCamFixed !== 'undefined' && tdrCamFixed && typeof tdrRecenterView === 'function') tdrRecenterView();
            else if (typeof recenter3DOnPlane === 'function') recenter3DOnPlane();
        }
        else engageFollowAircraft(true);   // pans back to the plane, keeping the zoom
    });

    canvas.addEventListener('mousedown', (e) => { 
        if (trackerModeSelect.value === '3d') return; 
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const geo = screenToGeo(e.clientX, e.clientY);

        measureClickHandled = false;

        // TDR cross-section picking (js/07d-tdr.js): while armed, mousedown only starts a map
        // pan; the point is placed on mouseup when the mouse did not drag. The auto-centered view
        // is often off the radar data, so the map must stay draggable mid-pick.
        if (typeof tdrSliceArm !== 'undefined' && tdrSliceArm) {
            isDraggingMap = true; dragStartX = e.clientX - mapOffsetX; dragStartY = e.clientY - mapOffsetY; canvas.dataset.downX = e.clientX; canvas.dataset.downY = e.clientY;
            canvas.dataset.maxDrag = '0';
            return;
        }

        if (isMeasuring) {
            // a right-click (or control-click) stops measuring in the contextmenu handler and adds no point
            if (e.button !== 0 || e.ctrlKey || filteredData.length === 0) return;
            const last = measurePointsGeo[measurePointsGeo.length - 1];
            if (measureClosesAt(mx, my)) { finishMeasureShape(); measureClickHandled = true; }
            // a second press on the last point, as in a double-click, adds nothing
            else if (!last || measurePxFrom(last, mx, my) > 4) {
                measurePointsGeo.push(geo);
                if (measureShape !== 'polygon' && measurePointsGeo.length === 2) { finishMeasureShape(); measureClickHandled = true; }
            }
            updateMeasureUI(); renderMapEngineFrame(currentIdx, filteredData[currentIdx]); return;
        }

        // Not measuring: clicking inside a committed shape grabs THAT shape only.
        if (drawnShapes.length > 0) {
            const hit = shapeIndexAtGeo(geo);
            if (hit >= 0) { isDraggingShape = true; draggingShapeIndex = hit; lastDragGeo = geo; return; }
        }
        
        isDraggingMap = true; dragStartX = e.clientX - mapOffsetX; dragStartY = e.clientY - mapOffsetY; canvas.dataset.downX = e.clientX; canvas.dataset.downY = e.clientY; 
    });
    
    canvas.addEventListener('mousemove', (e) => { 
        if (trackerModeSelect.value === '3d') return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const geo = screenToGeo(e.clientX, e.clientY);

        // Shapes, hover states, and the rubber-band line draw on the FOREGROUND canvas, so these
        // repaints reuse the cached background (no bgNeedsUpdate); only pan/zoom invalidate it.
        if (!isMeasuring) {
            if (isDraggingShape && draggingShapeIndex >= 0) {
                const dLat = geo.lat - lastDragGeo.lat; const dLon = geo.lon - lastDragGeo.lon;
                const shp = drawnShapes[draggingShapeIndex];
                if (shp) shp.points = shp.points.map(p => ({lat: p.lat + dLat, lon: p.lon + dLon}));
                lastDragGeo = geo; renderMapEngineFrame(currentIdx, filteredData[currentIdx]); return;
            } else if (drawnShapes.length > 0 && !isDraggingMap) {
                const hit = shapeIndexAtGeo(geo);
                canvas.style.cursor = hit >= 0 ? 'move' : 'grab';
                if (hit !== hoveredShapeIndex) { hoveredShapeIndex = hit; renderMapEngineFrame(currentIdx, filteredData[currentIdx]); }
            }
        }
        if (isMeasuring) canvas.style.cursor = measureClosesAt(mx, my) ? 'pointer' : 'crosshair';
        if (isMeasuring && measurePointsGeo.length > 0) { liveMouseGeo = geo; renderMapEngineFrame(currentIdx, filteredData[currentIdx]); }
        if (isDraggingMap) {
            disengageFollowAircraft(); mapOffsetX = e.clientX - dragStartX; mapOffsetY = e.clientY - dragStartY; bgNeedsUpdate = true;
            // Peak distance from the press point: a to-and-fro pan ends near its start, so the
            // net down-to-up distance alone would misread it as a click (see the mouseup).
            const peak = Math.hypot(e.clientX - parseFloat(canvas.dataset.downX || e.clientX), e.clientY - parseFloat(canvas.dataset.downY || e.clientY));
            if (peak > parseFloat(canvas.dataset.maxDrag || 0)) canvas.dataset.maxDrag = peak;
            renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
        }
    });
    
    canvas.addEventListener('mouseup', (e) => { 
        if (measureClickHandled) { measureClickHandled = false; isDraggingMap = false; return; }
        if (isDraggingShape) { isDraggingShape = false; draggingShapeIndex = -1; return; }
        isDraggingMap = false; if (trackerModeSelect.value === '3d') return;
        const totalDist = Math.sqrt(Math.pow(e.clientX - parseFloat(canvas.dataset.downX || 0), 2) + Math.pow(e.clientY - parseFloat(canvas.dataset.downY || 0), 2));
        // A clean click while the cross-section pick is armed places that point; any drag was a
        // pan. Judged by PEAK distance (a to-and-fro pan nets near zero), and the point is placed at
        // the PRESS position so a release slip cannot pull it off the aimed spot.
        if (typeof tdrSliceArm !== 'undefined' && tdrSliceArm && typeof tdrSliceMapClick === 'function') {
            const maxDrag = Math.max(totalDist, parseFloat(canvas.dataset.maxDrag || 0));
            if (maxDrag < 5 && tdrSliceMapClick(screenToGeo(parseFloat(canvas.dataset.downX || e.clientX), parseFloat(canvas.dataset.downY || e.clientY))) && filteredData.length) renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
            return;
        }
        if (totalDist < 5) handleTrackerCoordinatesClick(e);
    });

    canvas.addEventListener('mouseleave', () => {
        // Sliding the cursor off the map should NOT end measuring (too easy to trigger by accident).
        // Just stop any in-progress drag and clear the rubber-band preview line; keep all shapes + measure mode.
        isDraggingMap = false; isDraggingShape = false; draggingShapeIndex = -1;
        let needsRender = false;
        if (hoveredShapeIndex !== -1) { hoveredShapeIndex = -1; needsRender = true; }
        if (isMeasuring && liveMouseGeo) { liveMouseGeo = null; needsRender = true; }
        if (needsRender && filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
    });
    // Deliberate ways to STOP measuring entirely: right-click, the Stop button, or the Esc key.
    canvas.addEventListener('contextmenu', (e) => { if (isMeasuring) { e.preventDefault(); stopMeasuringState(); if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]); } });
    canvas.addEventListener('dblclick', (e) => {
        // While measuring, a double-click ends the polygon at that point, or the line when it has two.
        if (isMeasuring && measureShape === 'polygon' && measurePointsGeo.length >= 2) {
            finishMeasureShape();
            if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
            return;
        }
        if (!isMeasuring && performance.now() - measureFinishedAt > 500) resetMapView();
    });
    
    canvas.addEventListener('wheel', (e) => {
        if (trackerModeSelect.value === '3d') return;
        e.preventDefault(); disengageFollowAircraft(); if (isMeasuring) liveMouseGeo = null; const delta = e.deltaY > 0 ? 0.9 : 1.1; const rect = canvas.getBoundingClientRect(); const mouseX = e.clientX - rect.left; const mouseY = e.clientY - rect.top;
        const newScale = Math.min(Math.max(0.06, mapScale * delta), 400);  // way out for a synoptic/whole-basin view, way in to individual track samples
        mapOffsetX = mouseX - (mouseX - mapOffsetX) * (newScale / mapScale); mapOffsetY = mouseY - (mouseY - mapOffsetY) * (newScale / mapScale);
        mapScale = newScale; bgNeedsUpdate = true; if (filteredData.length > 0) renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
    }, { passive: false });

    function handleTrackerCoordinatesClick(e) {
        if (filteredData.length === 0 || isMeasuring) return;
        const rect = canvas.getBoundingClientRect(); const mouseX = e.clientX - rect.left; const mouseY = e.clientY - rect.top;
        for (let i = 0; i < customMarkers.length; i++) {
            const mIdx = customMarkers[i].idx; const dataPoint = filteredData[mIdx]; if (!dataPoint) continue;
            const markerX = getX(dataPoint.lon) * mapScale + mapOffsetX; const markerY = getY(dataPoint.lat) * mapScale + mapOffsetY;
            if (Math.sqrt((mouseX - markerX)**2 + (mouseY - markerY)**2) <= 14) { processPointAnalysisPlotting(dataPoint); break; }
        }
    }
