/* Mission Visualizer, NOAA Recon Archive browser (noaa-recon-api: https://joshmurdock.net/api)
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order.

   Lets a flight be loaded straight from the archive (Year -> Storm -> Mission dropdowns) instead of
   a manual file upload, and auto-loads the storm's whole-life best-track alongside it. Reuses
   RECON_API_BASE from js/02-satellite.js (same API, already used there for archive GOES tiles). */

    const reconYearSelect = document.getElementById('reconYearSelect');
    const reconStormSelect = document.getElementById('reconStormSelect');
    const reconMissionSelect = document.getElementById('reconMissionSelect');
    const reconLoadBtn = document.getElementById('reconLoadBtn');

    // <option> text can't hold HTML markup, so this swaps A-Z/a-z/0-9 for Unicode "Mathematical
    // Sans-Serif Bold" lookalikes to make the storm name / mission id read bold in the dropdown.
    const BOLD_UP = 0x1D5D4 - 65, BOLD_LOW = 0x1D5EE - 97, BOLD_DIGIT = 0x1D7EC - 48;
    function boldUnicode(str) {
        return String(str).replace(/[A-Za-z0-9]/g, ch => {
            const c = ch.charCodeAt(0);
            if (c >= 65 && c <= 90) return String.fromCodePoint(c + BOLD_UP);
            if (c >= 97 && c <= 122) return String.fromCodePoint(c + BOLD_LOW);
            return String.fromCodePoint(c + BOLD_DIGIT);
        });
    }
    const reconSourceLink = document.getElementById('reconSourceLink');
    const reconArchiveStatus = document.getElementById('reconArchiveStatus');

    // aircraft for an archive mission. the api labels some missions "Unknown Aircraft" with an empty tail
    // number, while the letter in the mission id always names the aircraft (H Kermit, I Miss Piggy,
    // N Gonzo), so that letter fills the gap, written in the api's own label format.
    const MISSION_LETTER_AIRCRAFT = {
        H: { aircraft: 'NOAA 42 (Kermit)', tail: 'N42' },
        I: { aircraft: 'NOAA 43 (Miss Piggy)', tail: 'N43' },
        N: { aircraft: 'NOAA 49 (Gonzo)', tail: 'N49' }
    };
    function missionAircraftInfo(m) {
        const known = v => !!v && !/unknown/i.test(v);
        const k = /^\d{8}([HIN])\d/i.exec((m && m.mission_id) || '');
        const fromId = k ? MISSION_LETTER_AIRCRAFT[k[1].toUpperCase()] : null;
        return {
            aircraft: known(m.aircraft) ? m.aircraft : (fromId ? fromId.aircraft : (known(m.tail_num) ? m.tail_num : '')),
            tail: known(m.tail_num) ? m.tail_num : (fromId ? fromId.tail : '')
        };
    }

    let reconYearsLanded = false;   // flips when the archive year list arrives; gates the pre-cache buttons
    function syncReconLoadButtonState() {
        if (!reconLoadBtn) return;
        const apiDown = isReconApiDown();
        reconLoadBtn.disabled = apiDown || !reconMissionSelect.value;
        // The batch flight load and the satellite pre-cache both work from the archive, so they
        // open once the archive bootstrap attempt is done (reconYearsLanded flips even when the
        // fetch fails) and grey out while the API is offline, with a tooltip saying why.
        const preBtn = document.getElementById('reconPreloadBtn');
        const batchBtn = document.getElementById('batchCacheBtn');
        [preBtn, batchBtn].forEach(b => {
            if (!b) return;
            if (!b.dataset.defaultTitle) b.dataset.defaultTitle = b.title;
            b.disabled = !(reconYearsLanded && !apiDown);
            b.title = apiDown ? 'Unavailable while the API is offline' : b.dataset.defaultTitle;
        });
        // Mission search needs the API (it fetches season indexes and loads by id).
        const searchInput = document.getElementById('missionSearchInput');
        if (searchInput) searchInput.disabled = !(reconYearsLanded && !apiDown);
    }

    let reconStormsForYear = [];      // last-fetched [{storm_name, storm_id, mission_count}] for the selected year
    let reconMissionsForStorm = [];   // last-fetched missions for the selected storm
    let reconMissionListCache = {};   // storm_name -> missions sorted newest first, prefetched per year
    let stormListReqId = 0;           // guards against an older year's slower fetch overwriting a newer one

    const RECON_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    // "Aug 12-16" / "Sep 24, Oct 9" span of a storm's missions, from flight_date YYYY-MM-DD.
    // order-agnostic: iso dates compare lexicographically, so first/last are swapped if needed.
    function reconDateSpan(missions) {
        const fmt = d => { const p = d.split('-'); return RECON_MONTHS[+p[1] - 1] + ' ' + (+p[2]); };
        let a = missions[0].flight_date, b = missions[missions.length - 1].flight_date;
        if (!a || !b) return '';
        if (a > b) { const t = a; a = b; b = t; }
        if (a === b) return fmt(a);
        return a.slice(0, 7) === b.slice(0, 7) ? fmt(a) + ' to ' + (+b.split('-')[2]) : fmt(a) + ' to ' + fmt(b);
    }

    let suppressReconStatus = false;   // true while reflectLoadedMissionInSelectors() drives the dropdowns
    let stormTrackFetchPromise = null; // last loadStormTrackForMission() run, so auto-load can wait it out
    function setReconStatus(msg) { if (!suppressReconStatus && reconArchiveStatus) reconArchiveStatus.textContent = msg || ''; }

    async function reconApiJson(path) {
        const resp = await fetch(RECON_API_BASE + path, { headers: reconAuthHeaders() });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
            // detail can be a string OR structured (FastAPI validation errors), stringify the
            // latter so status messages never read "[object Object]".
            let detail = (data && data.detail) || resp.statusText;
            if (detail && typeof detail !== 'string') detail = JSON.stringify(detail);
            const err = new Error(detail); err.status = resp.status; err.data = data; throw err;
        }
        return data;
    }

    function resetReconSelect(sel, placeholder) {
        sel.innerHTML = `<option value="">${placeholder}</option>`;
        sel.disabled = true;
    }

    // The select starts disabled with a "Loading..." placeholder in the markup, so a refresh never
    // offers a clickable empty list; it opens up only once the year list has actually arrived.
    async function populateReconYears() {
        try {
            const data = await reconApiJson('/v1/recon/years');
            const years = (data && data.years) || [];
            years.slice().reverse().forEach(y => {   // newest first, most-requested storms are recent
                const opt = document.createElement('option'); opt.value = y; opt.textContent = y; reconYearSelect.appendChild(opt);
            });
        } catch (e) { setReconStatus('Could not reach the recon archive (' + e.message + ').'); }
        reconYearSelect.options[0].textContent = 'Year...';
        reconYearSelect.disabled = false;
        reconYearSelect.style.cursor = '';
        reconYearsLanded = true;
        syncReconLoadButtonState();   // the pre-cache buttons open up with the year list
        ['archiveLoadingSpin', 'preloadBtnSpin', 'batchBtnSpin'].forEach(id => { const el = document.getElementById(id); if (el) el.remove(); });
    }
    const reconYearsReady = populateReconYears();

    // Shareable links: opening the page with ?mission=20241007N1 auto-loads that archive mission;
    // optional t=HHMMSS seeks the playhead there and view=2d|3d picks the tracker (both written by
    // the Share button). Deferred to window 'load' so every script file has parsed before the load
    // pipeline runs; a bad/unknown id just surfaces through loadReconMission's own error status.
    (function autoLoadSharedMission() {
        let shared = '', sharedT = '', sharedView = '';
        try {
            const params = new URLSearchParams(window.location.search);
            shared = (params.get('mission') || '').trim();
            sharedT = (params.get('t') || '').trim();
            sharedView = (params.get('view') || '').trim();
        } catch (e) { return; }
        if (!/^\d{8}[A-Z]+\d+$/i.test(shared)) return;
        // Refresh-as-reset: the params exist for SHARING (fresh navigations). On a reload,
        // strip them and start clean instead of re-loading the mission, so F5 resets the app.
        const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
        if (nav && nav.type === 'reload') {
            try { const u = new URL(window.location.href); ['mission', 't', 'view'].forEach(k => u.searchParams.delete(k)); history.replaceState(null, '', u); } catch (e) {}
            return;
        }
        window.addEventListener('load', async () => {
            const id = shared.toUpperCase();
            // A mission already in the on-device store opens from disk, the same path as the
            // previously-loaded picker, instead of downloading and parsing again. Only a store
            // miss (or a sparse preview-era record) goes through the network load.
            let opened = false;
            try {
                await missionStoreReady;
                let rec = preloadedMissions.get(id) || null;
                if (!rec || !rec.parsed) {
                    const stored = await missionIdbGet(id);
                    if (stored && stored.parsed) { rec = stored; preloadedMissions.set(id, rec); }
                }
                if (rec && rec.parsed && rec.isNc && !rec.uploaded) {
                    await openPreloadedMission(id);
                    opened = !!(reconArchiveMeta && reconArchiveMeta.missionId === id && filteredData.length);
                }
            } catch (e) { opened = false; }
            if (!opened) await loadReconMission(id);
            // The seek/tracker params apply as soon as the rows exist, ahead of the slower
            // storm-track fetch, so the shared moment is on screen from the first playable frame.
            applySharedPlaybackParams(sharedT, sharedView);
            // let the storm-track fetch write its final status message BEFORE the selector
            // reflection suppresses status writes, otherwise "Loaded ... + N obs best-track"
            // arrives mid-reflection and gets swallowed.
            try { await stormTrackFetchPromise; } catch (e) { }
            reflectLoadedMissionInSelectors();
        });
    })();

    // Apply a share link's t/view once its mission has loaded: switch the tracker first, then seek
    // the playhead to the first sample at/after the shared clock time.
    function applySharedPlaybackParams(t, view) {
        if ((view === '2d' || view === '3d') && trackerModeSelect.value !== view) {
            trackerModeSelect.value = view;
            trackerModeSelect.dispatchEvent(new Event('change'));
        }
        if (!/^\d{6}$/.test(t) || !filteredData.length) return;
        let sec = timeToSeconds(t);
        if (sec < filteredData[0].absSeconds) sec += 86400;   // shared moment past midnight relative to takeoff
        let idx = filteredData.findIndex(d => d.absSeconds >= sec);
        if (idx === -1) idx = filteredData.length - 1;
        currentIdx = idx;
        timelineSlider.value = idx;
        updateVisualComponents(currentIdx);
    }

    // the mission id a share link reopens: the archive mission, or for an uploaded file the mission id
    // its name starts with, so the link loads that same mission from the archive. '' when there is none.
    function shareMissionId() {
        if (reconArchiveMeta && reconArchiveMeta.missionId) return reconArchiveMeta.missionId;
        return (flightMetaData && missionNameKey(flightMetaData.id)) || '';
    }

    // Share button: copies a link that reopens this mission at the current playback moment in the
    // current tracker view. Enabled by updateMissionHeader() while the flight has a mission id.
    (function wireShareLink() {
        const btn = document.getElementById('shareLinkBtn');
        if (!btn) return;
        btn.addEventListener('click', async () => {
            const shareId = shareMissionId();
            if (!shareId || !filteredData.length) return;
            const row = filteredData[currentIdx] || filteredData[0];
            let url = '';
            try {
                const u = new URL(window.location.href);
                u.searchParams.set('mission', shareId);
                u.searchParams.set('t', row.time);
                u.searchParams.set('view', trackerModeSelect.value);
                url = u.toString();
            } catch (e) { return; }
            const hhmmss = row.time.slice(0,2) + ':' + row.time.slice(2,4) + ':' + row.time.slice(4);
            // The address bar mirrors the exact copied link, so copying the URL by hand shares the
            // same moment too; a later F5 still resets cleanly (the reload check strips the params).
            try { history.replaceState(null, '', url); } catch (e2) {}
            try {
                await navigator.clipboard.writeText(url);
                showToast('Share link copied, and it opens this mission at ' + hhmmss + 'Z in the ' + (trackerModeSelect.value === '3d' ? '3D' : '2D') + ' tracker.', 6000);
            } catch (e) {
                showToast('Couldn\'t copy to the clipboard, but the share link is in the address bar.', 6000);
            }
        });
    })();

    // Drive the Year/Storm/Flight selectors to match an auto-loaded shared mission, without
    // this a ?mission= load leaves them on their placeholders and the load card looks empty.
    // Cosmetic only: failures are swallowed and the loaded flight is unaffected.
    async function reflectLoadedMissionInSelectors() {
        if (!reconArchiveMeta) return;
        suppressReconStatus = true;   // the drive-by change handlers must not clobber "Loaded ..."
        try {
            await reconYearsReady;
            const year = String(reconArchiveMeta.missionId).slice(0, 4);
            if (![...reconYearSelect.options].some(o => o.value === year)) return;
            reconYearSelect.value = year;
            await onReconYearChange();
            const stormName = String(reconArchiveMeta.stormName || '').toLowerCase();
            const stormOpt = [...reconStormSelect.options].find(o => o.value.toLowerCase() === stormName);
            if (!stormOpt) return;
            reconStormSelect.value = stormOpt.value;
            await onReconStormChange();
            if ([...reconMissionSelect.options].some(o => o.value === reconArchiveMeta.missionId)) {
                reconMissionSelect.value = reconArchiveMeta.missionId;
            }
            syncReconLoadButtonState();
        } catch (e) { /* leave the placeholders */ }
        finally { suppressReconStatus = false; }
    }

    const onReconYearChange = async () => {
        resetReconSelect(reconStormSelect, 'Storm...');
        resetReconSelect(reconMissionSelect, 'Flight...');
        syncReconLoadButtonState();
        reconStormsForYear = []; reconMissionsForStorm = []; reconMissionListCache = {};
        const year = reconYearSelect.value;
        if (!year) return;
        const req = ++stormListReqId;
        reconStormSelect.options[0].textContent = 'Loading...';   // stays disabled until the list arrives
        reconStormSelect.style.cursor = 'progress';
        setReconStatus('Loading storms for ' + year + '...');
        try {
            const data = await reconApiJson('/v1/recon/' + year);
            if (req !== stormListReqId) return;
            reconStormsForYear = (data && data.storms) || [];
            // The storms payload carries no dates, so prefetch every storm's mission list in parallel
            // to date and sort the dropdown newest first and make the storm pick instant. A failed
            // list (e.g. "Unknown / Training", whose slash breaks its routing) sorts to the end.
            const lists = await Promise.all(reconStormsForYear.map(s =>
                reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(s.storm_name)).catch(() => null)));
            if (req !== stormListReqId) return;
            reconStormsForYear.forEach((s, i) => {
                const ms = (lists[i] && lists[i].missions) || null;
                if (ms && ms.length) {
                    ms.sort((a, b) => (b.start_unix || 0) - (a.start_unix || 0));   // newest flight first
                    reconMissionListCache[s.storm_name] = ms;
                    s._newestUnix = ms[0].start_unix || 0;
                    s._dateSpan = reconDateSpan(ms);
                } else { s._newestUnix = -Infinity; s._dateSpan = ''; }
            });
            reconStormsForYear.sort((a, b) => (b._newestUnix - a._newestUnix) || a.storm_name.localeCompare(b.storm_name));
            // Flights already on the device are hidden from the cascade so the loader lists only what
            // the user still needs. A storm whose every flight is loaded drops out too, and the option
            // count reflects the flights still available.
            let shownStorms = 0;
            reconStormsForYear.forEach(s => {
                const known = reconMissionListCache[s.storm_name];
                const avail = known ? known.filter(m => !preloadedMissions.has(m.mission_id)).length : null;
                if (avail === 0) return;
                const count = avail != null ? avail : s.mission_count;
                const opt = document.createElement('option'); opt.value = s.storm_name;
                opt.textContent = `${boldUnicode(s.storm_name)} (${count} flight${count === 1 ? '' : 's'}${s._dateSpan ? ', ' + s._dateSpan : ''})`;
                reconStormSelect.appendChild(opt);
                shownStorms++;
            });
            reconStormSelect.options[0].textContent = 'Storm...';
            reconStormSelect.disabled = false;
            reconStormSelect.style.cursor = '';
            syncReconLoadButtonState();   // mission lists just landed, the preload modal is usable now
            setReconStatus(reconStormsForYear.length ? (shownStorms ? '' : 'Every archived flight for ' + year + ' is already loaded.') : 'No archived recon flights found for ' + year + '.');
        } catch (e) {
            if (req === stormListReqId) {
                reconStormSelect.options[0].textContent = 'Storm...';
                reconStormSelect.style.cursor = '';
                setReconStatus('Could not load storms for ' + year + ' (' + e.message + ').');
            }
        }
    };
    reconYearSelect.addEventListener('change', onReconYearChange);

    const onReconStormChange = async () => {
        resetReconSelect(reconMissionSelect, 'Flight...');
        syncReconLoadButtonState();
        reconMissionsForStorm = [];
        const year = reconYearSelect.value, stormName = reconStormSelect.value;
        if (!year || !stormName) return;
        reconMissionSelect.options[0].textContent = 'Loading...';   // invisible on the (usual) prefetched path, no await before the restore
        reconMissionSelect.style.cursor = 'progress';
        setReconStatus('Loading flights for ' + stormName + '...');
        try {
            // Usually already prefetched (and sorted newest first) by the year handler above.
            let missions = reconMissionListCache[stormName];
            if (!missions) {
                const data = await reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(stormName));
                missions = ((data && data.missions) || []).slice().sort((a, b) => (b.start_unix || 0) - (a.start_unix || 0));
            }
            reconMissionsForStorm = missions;
            // Flights already on the device are left out so the loader lists only what's still needed.
            const availMissions = reconMissionsForStorm.filter(m => !preloadedMissions.has(m.mission_id));
            availMissions.forEach(m => {
                const opt = document.createElement('option'); opt.value = m.mission_id;
                // Mission id leads (its first 8 digits are the date, so a separate date column
                // would just repeat it in this narrow select).
                const ac = missionAircraftInfo(m).aircraft || 'Unknown';
                opt.textContent = `${boldUnicode(m.mission_id)} · ${ac} · ${m.obs_count} obs`;
                opt.title = `${m.flight_date} · ${ac} · ${m.obs_count} obs`;
                reconMissionSelect.appendChild(opt);
            });
            reconMissionSelect.options[0].textContent = 'Flight...';
            reconMissionSelect.disabled = false;
            reconMissionSelect.style.cursor = '';
            reconLoadBtn.disabled = availMissions.length === 0;
            setReconStatus(availMissions.length ? '' : (reconMissionsForStorm.length ? 'Every flight for ' + stormName + ' is already loaded.' : 'No archived flights found for ' + stormName + '.'));
        } catch (e) {
            reconMissionSelect.options[0].textContent = 'Flight...';
            reconMissionSelect.style.cursor = '';
            setReconStatus('Could not load flights for ' + stormName + ' (' + e.message + ').');
        }
    };
    reconStormSelect.addEventListener('change', onReconStormChange);

    reconMissionSelect.addEventListener('change', () => { syncReconLoadButtonState(); });

    reconLoadBtn.addEventListener('click', () => {
        const missionId = reconMissionSelect.value;
        if (missionId) loadReconMission(missionId);
    });

    // free-text mission search
    // The Year -> Storm -> Flight cascade is exact but unforgiving: a flight filed under the wrong
    // storm, or one of the dozens in "Unknown / Training", is easy to lose. This searches a whole
    // season's missions by any of id / storm / date / aircraft, loads any full mission id
    // directly (mission ids are unique across all years, so the storm need not be known), and a
    // bare storm name with no year finds that storm across every season, newest first.
    (function wireMissionSearch() {
        const input = document.getElementById('missionSearchInput');
        const results = document.getElementById('missionSearchResults');
        if (!input || !results) return;
        const MISSION_ID_RE = /^\d{8}[A-Za-z]\d+$/;
        const yearIndex = {};        // year -> flat [{...mission, storm_name}]; fetched once per year
        const stormsByYear = {};     // year -> [{storm_name, mission_count, ...}]; one light request per season
        let searchSeq = 0;           // guards a slow index fetch against a newer keystroke

        // Every season in the archive, newest first (the year select is populated newest first).
        function allYears() {
            return [...reconYearSelect.options].map(o => o.value).filter(Boolean);
        }
        async function fetchYearStorms(year) {
            if (stormsByYear[year]) return stormsByYear[year];
            const data = await reconApiJson('/v1/recon/' + year);
            stormsByYear[year] = (data && data.storms) || [];
            return stormsByYear[year];
        }

        // Every mission for a season, flattened across its storms (Unknown / Training included).
        async function fetchYearIndex(year) {
            if (yearIndex[year]) return yearIndex[year];
            const data = await reconApiJson('/v1/recon/' + year);
            const storms = (data && data.storms) || [];
            const lists = await Promise.all(storms.map(s =>
                reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(s.storm_name)).catch(() => null)));
            const flat = [];
            storms.forEach((s, i) => ((lists[i] && lists[i].missions) || []).forEach(m => flat.push(Object.assign({ storm_name: s.storm_name }, m))));
            yearIndex[year] = flat;
            return flat;
        }

        function hideResults() { results.classList.add('hidden'); results.innerHTML = ''; }
        function renderRows(rows) {
            results.innerHTML = '';
            results.appendChild(rows);
            results.classList.remove('hidden');
        }
        const rowFrag = () => document.createDocumentFragment();
        function noteRow(text) {
            const d = document.createElement('div');
            d.className = 'px-2.5 py-1.5 text-faint bg-panel';
            d.textContent = text;
            return d;
        }
        // SEB-archive reminder appended to empty search results: a missing mission usually means
        // the flight hasn't been filed to the SEB Archive yet (can lag a day), not a bad query.
        function sebHintRow() {
            const d = document.createElement('div');
            d.className = 'px-2.5 py-1.5 bg-panel';
            d.style.cssText = 'color:var(--warn);display:flex;align-items:center;gap:6px;font-size:10.5px;line-height:1.35;';
            d.innerHTML = '<span aria-hidden="true" style="flex:none;display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;border:1.5px solid var(--warn);border-radius:50%;font-size:9px;font-weight:700;">?</span>' +
                '<span>Can\'t find the mission you\'re looking for? New flights can take up to a day to show up in the SEB Archive, so you can upload the file yourself below in the meantime.</span>';
            return d;
        }
        function missionRow(m, primary) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'block w-full text-left px-2.5 py-1.5 border-b border-hairline last:border-b-0 hover:bg-[color-mix(in_oklab,var(--accent)_50%,transparent)] hover:text-ink transition-colors ' + (primary ? 'bg-accent-soft text-accent font-semibold' : 'text-ink bg-panel');
            const meta = [m.storm_name, m.flight_date, missionAircraftInfo(m).aircraft].filter(Boolean).join(' · ');
            b.innerHTML = `<span class="font-semibold">${primary ? '↵ Load ' : ''}${escapeHtml(m.mission_id)}</span>${meta ? ' <span class="text-muted font-normal">· ' + escapeHtml(meta) + '</span>' : ''}`;
            b.addEventListener('mousedown', (e) => { e.preventDefault(); hideResults(); input.blur(); loadReconMission(m.mission_id); });
            return b;
        }
        // one row per storm season hit ("MILTON · 2024 · 7 flights"); clicking drills into its flights
        function stormRow(year, s) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'block w-full text-left px-2.5 py-1.5 border-b border-hairline last:border-b-0 hover:bg-[color-mix(in_oklab,var(--accent)_50%,transparent)] hover:text-ink transition-colors text-ink bg-panel';
            const n = s.mission_count;
            b.innerHTML = `<span class="font-semibold">${escapeHtml(s.storm_name)}</span> <span class="text-muted font-normal">· ${escapeHtml(String(year))}${n ? ' · ' + n + ' flight' + (n === 1 ? '' : 's') : ''}</span>`;
            b.addEventListener('mousedown', (e) => { e.preventDefault(); expandStorm(year, s.storm_name); });
            return b;
        }
        // drill into one storm from a cross-year hit: list its flights newest first, right in the
        // dropdown, each row loading directly
        async function expandStorm(year, stormName) {
            const seq = ++searchSeq;
            const frag = rowFrag();
            frag.appendChild(noteRow('Loading ' + stormName + ' · ' + year + '...'));
            renderRows(frag);
            let missions = [];
            try {
                const data = await reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(stormName));
                missions = ((data && data.missions) || []).slice().sort((a, b) => (b.start_unix || 0) - (a.start_unix || 0));
            } catch (e) { /* fall through to the empty list */ }
            if (seq !== searchSeq) return;
            const out = rowFrag();
            out.appendChild(noteRow(stormName + ' · ' + year + (missions.length ? '' : ': no flights listed.')));
            missions.forEach(m => out.appendChild(missionRow(Object.assign({ storm_name: stormName }, m), false)));
            renderRows(out);
        }
        // all-years storm-name matching: one storms request per season (cached), tokens matched
        // against the storm name, hits rendered newest season first. lead is prepended to the
        // empty/found note when this runs as the season search's fallback.
        async function renderStormHits(raw, seq, lead) {
            const yrs = allYears();
            const out = rowFrag();
            if (!yrs.length) { out.appendChild(noteRow('The archive year list has not loaded yet.')); renderRows(out); return; }
            const lists = await Promise.all(yrs.map(y => fetchYearStorms(y).catch(() => [])));
            if (seq !== searchSeq) return;
            const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
            const hits = [];
            yrs.forEach((y, i) => lists[i].forEach(s => {
                const name = (s.storm_name || '').toLowerCase();
                if (tokens.every(t => name.includes(t))) hits.push({ year: y, storm: s });
            }));
            if (!hits.length) {
                out.appendChild(noteRow((lead ? lead + ' No storms with that name in any other year either.'
                    : 'No storms named "' + raw + '" in any year. Add a year or a mission id to search flights.')));
                out.appendChild(sebHintRow());
                renderRows(out);
                return;
            }
            if (lead) out.appendChild(noteRow(lead + ' Storms with that name in other years:'));
            const CAP = 60;
            hits.slice(0, CAP).forEach(h => out.appendChild(stormRow(h.year, h.storm)));
            if (hits.length > CAP) out.appendChild(noteRow('Showing ' + CAP + ' of ' + hits.length + ' storms; type more of the name.'));
            renderRows(out);
        }

        // Which season(s) to search: any 4-digit year in the query (an 8-digit id/date leads with
        // one), else the year picked in the cascade.
        function yearsFor(q) {
            const set = new Set();
            (q.match(/(?:19|20)\d{2}/g) || []).forEach(y => set.add(y));
            if (!set.size && reconYearSelect.value) set.add(reconYearSelect.value);
            return [...set];
        }

        async function runSearch() {
            const raw = input.value.trim();
            const seq = ++searchSeq;
            if (!raw) { hideResults(); return; }
            const idHit = MISSION_ID_RE.test(raw) ? raw.toUpperCase() : null;
            const years = yearsFor(raw);
            const frag = rowFrag();
            if (idHit) frag.appendChild(missionRow({ mission_id: idHit }, true));
            if (!years.length) {
                // no year in the text and none picked in the cascade: treat the query as a storm
                // name and search every season
                if (idHit) { renderRows(frag); return; }
                frag.appendChild(noteRow('Searching all years...'));
                renderRows(frag);
                await renderStormHits(raw, seq, '');
                return;
            }
            frag.appendChild(noteRow('Searching ' + years.join(', ') + '...'));
            renderRows(frag);
            let pool = [];
            try {
                const idx = await Promise.all(years.map(y => fetchYearIndex(y).catch(() => [])));
                pool = idx.flat();
            } catch (e) { /* fall through to the empty pool */ }
            if (seq !== searchSeq) return;   // a newer keystroke already superseded this
            const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
            const matches = pool.filter(m => {
                const ai = missionAircraftInfo(m);
                const hay = `${m.mission_id} ${m.storm_name} ${m.flight_date} ${ai.aircraft} ${ai.tail}`.toLowerCase();
                return tokens.every(t => hay.includes(t));
            }).sort((a, b) => (b.start_unix || 0) - (a.start_unix || 0));
            const out = rowFrag();
            if (idHit) out.appendChild(missionRow({ mission_id: idHit }, true));
            const CAP = 60;
            matches.slice(0, CAP).forEach(m => { if (m.mission_id !== idHit) out.appendChild(missionRow(m, false)); });
            if (!matches.length && !idHit) {
                // the searched season came from the cascade pick, not the text, so a miss there
                // may just be a stale year: look for the name across the other seasons before
                // giving up (typing IAN with 2024 still selected should find IAN 2022)
                if (!/(?:19|20)\d{2}/.test(raw)) {
                    out.appendChild(noteRow('No missions match in ' + years.join(', ') + '. Checking other years...'));
                    renderRows(out);
                    await renderStormHits(raw, seq, 'No missions match in ' + years.join(', ') + '.');
                    return;
                }
                out.appendChild(noteRow('No missions match in ' + years.join(', ') + '.'));
                out.appendChild(sebHintRow());
            }
            else if (matches.length > CAP) out.appendChild(noteRow('Showing ' + CAP + ' of ' + matches.length + '; refine the search to narrow it.'));
            renderRows(out);
        }

        let searchDebounce = null;
        input.addEventListener('input', () => { clearTimeout(searchDebounce); searchDebounce = setTimeout(runSearch, 220); });
        input.addEventListener('focus', () => { if (input.value.trim()) runSearch(); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); const q = input.value.trim().toUpperCase(); if (MISSION_ID_RE.test(q)) { hideResults(); input.blur(); loadReconMission(q); } }
            else if (e.key === 'Escape') { hideResults(); input.blur(); }
        });
        // Close only on a click outside the search box, so the dropdown stays open while the user
        // scrolls or hovers its rows (a blur-to-close raced the scroll and shut it mid-reach).
        const wrap = document.getElementById('missionSearchWrap');
        document.addEventListener('mousedown', (e) => { if (wrap && !wrap.contains(e.target)) hideResults(); });
    })();

    // Convert one mission's decimated obs ([unix_time, lat, lon, wind_kt, wind_dir, sfmr_kt, alt_m])
    // into the same tab-separated format parseEntireFile() already consumes for uploaded .txt/.nc
    // files, reuses ALL of the existing parse/clean/interpolate pipeline instead of duplicating it.
    // parseEntireFile requires >=10 tab fields per row (an upload-format guard), so two unused
    // trailing columns pad every row out to that minimum.
    function reconObsToTsv(mission) {
        const headers = ['HH', 'MM', 'SS', 'LATref', 'LONref', 'WSkt.d', 'WD.d', 'ALTref', 'X1', 'X2'];
        let tsv = headers.join('\t') + '\n';
        (mission.obs || []).forEach(o => {
            const [t, lat, lon, windKt, windDir, , altM] = o;
            const d = new Date(t * 1000);
            const HH = String(d.getUTCHours()).padStart(2, '0'), MM = String(d.getUTCMinutes()).padStart(2, '0'), SS = String(d.getUTCSeconds()).padStart(2, '0');
            const row = [HH, MM, SS, lat, lon, windKt ?? '', windDir ?? '', altM ?? '', '', ''];
            tsv += row.join('\t') + '\n';
        });
        return tsv;
    }

    // Stream a URL's body, reporting real byte progress via onProgress(received, total). Falls back to
    // a plain (progress-less) arrayBuffer() read if the response has no body stream or no Content-Length.
    async function fetchArrayBufferWithProgress(url, onProgress, signal) {
        // only ever called with recon-api mission-download urls, so attach the Bearer token too.
        const resp = await fetch(url, { headers: reconAuthHeaders(), signal });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const total = parseInt(resp.headers.get('Content-Length') || '0', 10);
        if (!resp.body || !total) return await resp.arrayBuffer();
        const reader = resp.body.getReader();
        const chunks = []; let received = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value); received += value.length;
            if (onProgress) onProgress(received, total);
        }
        const buf = new Uint8Array(received); let offset = 0;
        chunks.forEach(c => { buf.set(c, offset); offset += c.length; });
        return buf.buffer;
    }

    // the archive download in progress, stopped from the upload box in the loading screen's bubble
    let reconDownloadAbort = null;
    function stopReconDownloadForUpload() {
        if (reconDownloadAbort) reconDownloadAbort.abort();
        hideLoadingOverlay();
        document.getElementById('fileInput').click();   // still inside the click, so the file picker opens
    }
    (function wireDownloadStop() {
        const b = document.getElementById('loadingDlUpload');
        if (b) b.addEventListener('click', stopReconDownloadForUpload);
        // the archive link opens in its own tab (its default action) and stops this load, so the
        // upload box is free once the file is downloaded
        const a = document.getElementById('loadingDlLink');
        if (a) a.addEventListener('click', () => {
            if (reconDownloadAbort) reconDownloadAbort.abort();
            hideLoadingOverlay();
        });
    })();
    // the mission's folder in the SEB archive: the folder of its source NetCDF, or else built from the
    // mission id (its first four digits are the year)
    function reconMissionFolderUrl(mission) {
        if (mission && mission.source_url && /\/MET\//.test(mission.source_url)) return mission.source_url.replace(/[^/]*$/, '');
        const id = mission && mission.mission_id;
        return /^\d{8}/.test(id || '') ? `https://seb.omao.noaa.gov/pub/acdata/${id.slice(0, 4)}/MET/${id}/` : 'https://seb.omao.noaa.gov/pub/acdata/';
    }

    async function loadReconMission(missionId) {
        showLoadingOverlay();   // resets the spinner (no stale checkmark), subtext, and any leftover progress bar
        const subtext = document.getElementById('loadingOverlaySubtext');
        syncReconLoadButtonState();
        setReconStatus('Fetching mission ' + missionId + '...');

        let mission;
        try {
            mission = await reconApiJson('/v1/recon/mission/' + encodeURIComponent(missionId));
            if (!mission.obs || mission.obs.length === 0) throw new Error('mission has no observations');
        } catch (e) {
            setReconStatus('Could not load mission ' + missionId + ' (' + e.message + '), so try again or upload it yourself.');
            hideLoadingOverlay();
            syncReconLoadButtonState();
            return;
        }

        clearLoadedMedia();
        const prevMeta = flightMetaData;
        flightMetaData = { id: `${mission.mission_id} (${mission.storm_name})`, date: mission.flight_date, aircraft: missionAircraftInfo(mission).aircraft || 'Unknown' };

        // Primary path: stream the mission's original full-resolution NetCDF through the API's
        // CORS-open download endpoint into the same parseEntireFile() pipeline a manual .nc upload
        // uses (parse worker + parser core), so every recorded variable is available, not just the
        // ~7-field decimated preview. Falls back to that decimated JSON if the download or parse
        // fails or yields no usable rows.
        let usedFullRes = false;
        const progWrap = document.getElementById('loadingProgressWrap');
        const progPct = document.getElementById('loadingProgressPct');
        const progSpeed = document.getElementById('loadingProgressSpeed');
        const dlNote = document.getElementById('loadingDlNote');
        const hideProgress = () => { if (progWrap) progWrap.classList.add('hidden'); };
        try {
            if (subtext) subtext.textContent = `Downloading flight data for ${mission.mission_id}...`;
            if (progWrap) progWrap.classList.remove('hidden');
            if (dlNote) dlNote.classList.remove('hidden');   // stays up through the parse, until the overlay closes
            const dlLink = document.getElementById('loadingDlLink'); if (dlLink) dlLink.href = reconMissionFolderUrl(mission);
            const dlStart = performance.now();
            const dlAbort = new AbortController(); reconDownloadAbort = dlAbort;
            // stopping from the bubble puts the header and status back right away, because a file
            // picked from the upload box may start its own load before this one unwinds
            dlAbort.signal.addEventListener('abort', () => {
                flightMetaData = prevMeta;
                if (typeof updateMissionHeader === 'function') updateMissionHeader();
                setReconStatus(`Stopped loading ${missionId}, so you can upload the file yourself once you have it.`);
                syncReconLoadButtonState();
            });
            const buf = await fetchArrayBufferWithProgress(
                RECON_API_BASE + '/v1/recon/mission/' + encodeURIComponent(missionId) + '/download',
                (received, total) => {
                    const pct = Math.round(received / total * 100);
                    const mb = n => (n / 1048576).toFixed(1);
                    const secs = Math.max(0.05, (performance.now() - dlStart) / 1000);
                    const speed = (received / 1048576 / secs).toFixed(1);   // MB/s, running average
                    if (progPct) progPct.textContent = `${pct}% · ${mb(received)} / ${mb(total)} MB`;
                    if (progSpeed) progSpeed.textContent = `${speed} MB/s`;
                    if (subtext) subtext.textContent = `Downloading flight data... ${pct}%`;
                    setReconStatus(`Downloading ${mission.mission_id}... ${pct}% (${mb(received)} / ${mb(total)} MB, ${speed} MB/s)`);
                    // Backgrounded tabs stop repainting, so this text can look frozen while the download
                    // keeps progressing underneath. The document title still updates while hidden, so
                    // mirror the percent there; updateMissionHeader() overwrites it once loading finishes.
                    document.title = `${pct}% ↓ ${mission.mission_id} · AOC Mission Visualizer`;
                },
                dlAbort.signal
            );
            if (subtext) subtext.textContent = 'Parsing flight variables...';
            hideProgress();
            // the bubble can still stop the load while the file parses, so a flight picked from the
            // upload box is never replaced by this one finishing behind it
            const parsed = await parseFlightSource(buf).finally(() => { if (reconDownloadAbort === dlAbort) reconDownloadAbort = null; });
            if (dlAbort.signal.aborted) throw new DOMException('stopped', 'AbortError');
            applyParsedFlight(parsed);
            usedFullRes = true;
        } catch (e) {
            // stopped from the bubble: the abort listener above already restored the header and status,
            // and the overlay closed on the click, so nothing here may touch a load that started since
            if (e && e.name === 'AbortError') return;
            hideProgress();
            // Full resolution only: no decimated-preview fallback, so a loaded flight always carries
            // every recorded variable rather than the sparse ~7-field copy. A failed download/parse
            // reports and aborts instead of opening a preview.
            setReconStatus(`Could not load the full-resolution flight for ${missionId} (${e.message}), so try again or upload it yourself.`);
            hideLoadingOverlay();
            syncReconLoadButtonState();
            return;
        }
        hideProgress();
        if (subtext) subtext.textContent = 'Pulling variables...';   // restore the default for the next (manual-upload) use of this overlay

        isNcFile = usedFullRes;
        // parseEntireFile() resets reconArchiveMeta/the source link at its top (so a manual upload
        // afterwards doesn't inherit stale archive state), so this metadata must be set AFTER it
        // returns, not before, or its own reset would immediately wipe what we just set.
        reconArchiveMeta = { missionId: mission.mission_id, stormName: mission.storm_name, stormId: mission.storm_id, aircraft: mission.aircraft, tailNum: mission.tail_num, sourceUrl: mission.source_url };
        updateMissionHeader();   // re-run with reconArchiveMeta now set so the subline picks up the storm name
        // Reflect the loaded mission in the URL so the address bar is a shareable link. Only the
        // Share button writes t/view, so a fresh load clears any stale pair.
        try { const u = new URL(window.location.href); u.searchParams.set('mission', mission.mission_id); u.searchParams.delete('t'); u.searchParams.delete('view'); history.replaceState(null, '', u); } catch (e) {}
        if (mission.source_url) {
            reconSourceLink.href = mission.source_url; reconSourceLink.classList.remove('hidden');
            reconSourceLink.title = 'Download the original NetCDF file this mission was loaded from';
        } else { reconSourceLink.classList.add('hidden'); }

        if (usedFullRes) setReconStatus(`Loaded ${mission.mission_id} (${allParsedData.length} samples), now fetching the storm track...`);
        else setReconStatus(`Loaded ${mission.obs_count} reduced samples for ${mission.mission_id}, now fetching the storm track...`);
        // Every archive mission loaded this session joins the preloaded list too, so it can be
        // reopened instantly without an explicit preload. Rows are captured by reference now
        // (another load may replace allParsedData before the storm fetch settles).
        const parsedRef = { rows: allParsedData, stats: lastParseStats };
        stormTrackFetchPromise = loadStormTrackForMission(mission).then(() => {   // fire-and-forget; awaited only by autoLoadSharedMission
            savePreloadedMission(mission.mission_id, {
                mission, parsed: parsedRef, isNc: usedFullRes,
                storm: stormTrackPoints.length ? { points: stormTrackPoints, meta: stormTrackMeta } : null
            });
            updatePreloadedSelect(mission.mission_id);
        });

        syncReconLoadButtonState();
    }

    // Best-track (every ~6-hourly fix) for the WHOLE storm life, not just the flight's window, so the
    // map shows where the storm came from and where it went. storm_id is an ATCF id like "AL142024":
    // first 2 chars are the basin NHC's /v1/storms endpoints need to disambiguate reused names.
    // Pure fetch (no globals): shared by the live loader and the mission preloader.
    async function fetchStormTrackData(mission) {
        const stormName = mission.storm_name;
        if (!stormName || /unknown|training/i.test(stormName)) return null;
        const basin = mission.storm_id ? mission.storm_id.slice(0, 2) : undefined;
        const params = new URLSearchParams({}); if (basin) params.set('basin', basin);
        const qs = params.toString();
        const track = await reconApiJson(`/v1/storms/${mission.year}/${encodeURIComponent(stormName)}${qs ? '?' + qs : ''}`);
        return {
            points: (track.points || []).map(p => ({
                ms: Date.parse(p.datetime_utc), lat: p.lat, lon: p.lon,
                windKt: p.wind_kt, pressureMb: p.pressure_mb, category: p.category, status: p.status
            })).filter(p => isFinite(p.ms)),
            meta: { year: track.year, name: track.name, basin: track.basin, atcfId: track.atcf_id }
        };
    }

    async function loadStormTrackForMission(mission) {
        stormTrackPoints = []; stormTrackMeta = null;
        if (!mission.storm_name || /unknown|training/i.test(mission.storm_name)) { setReconStatus(`Loaded ${mission.mission_id}, which has no named storm, so there's no best-track to fetch.`); refreshStormTrackDisplay(); return; }
        try {
            const track = await fetchStormTrackData(mission);
            stormTrackPoints = track.points; stormTrackMeta = track.meta;
            setReconStatus(`Loaded ${mission.mission_id} for ${track.meta.name}.`);
        } catch (e) {
            setReconStatus(`Loaded ${mission.mission_id}, but no best-track was found for ${mission.storm_name} (${e.message}).`);
        }
        refreshStormTrackDisplay();
    }

    // Show/hide the "Storm Track" toggle (only meaningful once a track is loaded) and repaint.
    function refreshStormTrackDisplay() {
        const label = document.getElementById('stormTrackToggleLabel');
        if (label) label.style.display = stormTrackPoints.length > 0 ? 'flex' : 'none';
        bgNeedsUpdate = true;
        if (typeof threeDInitialized !== 'undefined' && threeDInitialized) build3DScene();
        if (filteredData.length > 0) updateVisualComponents(currentIdx);
    }

    document.getElementById('toggleStormTrack').addEventListener('change', (e) => {
        showStormTrack = e.target.checked;
        if (typeof threeDInitialized !== 'undefined' && threeDInitialized) build3DScene();
        if (filteredData.length > 0) updateVisualComponents(currentIdx);
    });

    // Color a best-track segment/point by intensity: monotonic cool-to-hot ramp (the standard
    // Saffir-Simpson track-map palette) so a stronger category always reads as more severe.
    function stormWindColor(windKt) {
        if (windKt == null) return '#94a3b8';            // unknown intensity, neutral grey
        if (windKt < 34) return '#5ebaff';               // tropical depression
        if (windKt < 64) return '#00faf4';               // tropical storm
        if (windKt < 83) return '#ffffcc';               // cat 1
        if (windKt < 96) return '#ffe775';               // cat 2
        if (windKt < 113) return '#ffc140';              // cat 3
        if (windKt < 137) return '#ff8f20';              // cat 4
        return '#ff6060';                                // cat 5
    }

    // Short label drawn inside each best-track marker (matches the buckets above).
    function stormCatLabel(windKt) {
        if (windKt == null) return '';
        if (windKt < 34) return 'TD';
        if (windKt < 64) return 'TS';
        if (windKt < 83) return '1';
        if (windKt < 96) return '2';
        if (windKt < 113) return '3';
        if (windKt < 137) return '4';
        return '5';
    }

    // Nearest best-track fix to the current playback time (points are chronological, ~6h apart).
    function nearestStormPoint(ms) {
        if (!stormTrackPoints.length) return null;
        let bestIdx = 0, bestDiff = Math.abs(stormTrackPoints[0].ms - ms);
        for (let i = 1; i < stormTrackPoints.length; i++) {
            const diff = Math.abs(stormTrackPoints[i].ms - ms);
            if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
        }
        return { point: stormTrackPoints[bestIdx], idx: bestIdx, diffMs: bestDiff };
    }

    // Expected storm center at a moment: linear interpolation between the two best-track fixes
    // bracketing that time, weighted by how far the clock is from each observation. The fixes
    // are ~6-hourly and the storm moves meaningfully between them, so this gives where the
    // center IS rather than where the nearest observation put it. Clamped to the track's ends.
    function interpStormCenter(ms) {
        if (!stormTrackPoints.length) return null;
        const pts = stormTrackPoints;
        if (ms <= pts[0].ms) return { lat: pts[0].lat, lon: pts[0].lon, windKt: pts[0].windKt };
        const end = pts[pts.length - 1];
        if (ms >= end.ms) return { lat: end.lat, lon: end.lon, windKt: end.windKt };
        for (let i = 1; i < pts.length; i++) {
            if (ms <= pts[i].ms) {
                const a = pts[i - 1], b = pts[i];
                const f = (b.ms - a.ms) > 0 ? (ms - a.ms) / (b.ms - a.ms) : 0;
                let dLon = b.lon - a.lon;   // short way round for a dateline-straddling pair
                if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
                const wa = a.windKt != null ? a.windKt : 0, wb = b.windKt != null ? b.windKt : 0;
                return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + dLon * f, windKt: wa + (wb - wa) * f };
            }
        }
        return { lat: end.lat, lon: end.lon, windKt: end.windKt };
    }

    // Estimated storm center at the current playback time: the point on the best track where the
    // storm is interpolated to be right now (interpStormCenter), which the spinning cyclone marker
    // both trackers draw follows (drawStormTrack2D in 2D, stormNowDisc3D/stormNowArms3D in 3D).
    // Null when no track or flight is loaded. Refreshed from updateVisualComponents().
    let stormNow = null;
    function updateStormNowMarker() {
        if (!showStormTrack || stormTrackPoints.length === 0 || flightMetaData.date === 'Unknown' || filteredData.length === 0) { stormNow = null; return; }
        const row = filteredData[currentIdx]; if (!row) { stormNow = null; return; }
        const flightMs = new Date(flightMetaData.date + 'T00:00:00Z').getTime() + row.absSeconds * 1000;
        stormNow = interpStormCenter(flightMs);
    }

    // Hover tooltip for individual best-track points on the 2D map. Uses ONLY the storm-track fix's
    // own fields (category/status, wind, pressure, observation time), never anything flight-level.
    // Hit-tested in SCREEN space (constant pixel radius) so the target size doesn't shrink when zoomed out.
    function stormPointIndexAt(mx, my) {
        if (!showStormTrack || stormTrackPoints.length === 0 || trackerModeSelect.value !== '2d') return -1;
        // Generous radius: the dots are only ~9px wide and an arrow cursor's hotspot is at its very
        // tip, so a tight radius forces pixel-perfect aiming ("hover just under the point" syndrome).
        const HIT_R = 12, hitR2 = HIT_R * HIT_R;
        let best = -1, bestD2 = hitR2;
        for (let i = 0; i < stormTrackPoints.length; i++) {
            const p = stormTrackPoints[i];
            const sx = mapOffsetX + mapScale * getX(p.lon);
            const sy = mapOffsetY + mapScale * getY(p.lat);
            const dx = sx - mx, dy = sy - my, d2 = dx * dx + dy * dy;
            if (d2 <= bestD2) { bestD2 = d2; best = i; }
        }
        return best;
    }

    function formatStormPointTooltip(p) {
        const timeStr = isFinite(p.ms) ? new Date(p.ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '-';
        const windTxt = p.windKt != null ? `${p.windKt} kt` : '-';
        const presTxt = p.pressureMb != null ? `${p.pressureMb} mb` : '-';
        const catTxt = escapeHtml(p.category || p.status || '-');
        return `<div class="font-bold" style="color:${stormWindColor(p.windKt)}">${catTxt}</div>`
            + `<div>Time: ${timeStr}</div>`
            + `<div>Wind: ${windTxt}</div>`
            + `<div>Pressure: ${presTxt}</div>`;
    }

    (function wireStormTrackHover() {
        const tooltip = document.getElementById('stormTrackTooltip');
        if (!tooltip || !canvas) return;
        canvas.addEventListener('mousemove', (e) => {
            if (isDraggingMap || isDraggingShape || isMeasuring) { tooltip.classList.add('hidden'); return; }
            const rect = canvas.getBoundingClientRect();
            const mx = e.clientX - rect.left, my = e.clientY - rect.top;
            const idx = stormPointIndexAt(mx, my);
            if (idx !== hoveredStormIdx) {
                hoveredStormIdx = idx;
                if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
            }
            if (idx >= 0) {
                tooltip.innerHTML = formatStormPointTooltip(stormTrackPoints[idx]);
                // Show the card ABOVE the point (not trailing under the cursor) so the data never
                // is beneath what you're pointing at; flip below only when clipped by the top edge.
                tooltip.style.left = (e.clientX + 14) + 'px';
                if (e.clientY > 130) {
                    tooltip.style.top = (e.clientY - 12) + 'px';
                    tooltip.style.transform = 'translateY(-100%)';
                } else {
                    tooltip.style.top = (e.clientY + 18) + 'px';
                    tooltip.style.transform = 'none';
                }
                tooltip.classList.remove('hidden');
                canvas.style.cursor = 'pointer';
            } else {
                tooltip.classList.add('hidden');
                if (drawnShapes.length === 0) canvas.style.cursor = '';
            }
        });
        canvas.addEventListener('mouseleave', () => {
            tooltip.classList.add('hidden');
            if (hoveredStormIdx !== -1) {
                hoveredStormIdx = -1;
                if (filteredData.length > 0 && trackerModeSelect.value === '2d') renderMapEngineFrame(currentIdx, filteredData[currentIdx]);
            }
        });
    })();

    // mission preloader: download + parse flights in the background (like the satellite tile
    // pre-cache, but for flight data). Records live in a session Map mirrored write-through into
    // IndexedDB (db aocPreloadedMissions), so preloaded flights survive reloads and open with no
    // download or parse on any later visit. The preloaded list is its own dropdown; the Preload
    // button opens a modal where any of the selected year's missions can be queued together. ---
    const preloadedMissions = new Map();   // missionId -> { mission, parsed { rows, stats }, isNc, storm }; stored-only stubs carry no parsed
    const PRELOADED_STORE_MAX = 24;        // full-resolution missions are tens of MB each in IndexedDB, so keep a cap; 24 stays well inside the origin quota

    let missionDB = null;
    const missionStoreReady = new Promise(resolve => {
        try {
            const rq = indexedDB.open('aocPreloadedMissions', 1);
            rq.onupgradeneeded = () => {
                rq.result.createObjectStore('missions');   // missionId -> full record, rows included
                rq.result.createObjectStore('meta');       // missionId -> light listing entry for the dropdown
            };
            rq.onerror = () => resolve();
            rq.onsuccess = () => { missionDB = rq.result; resolve(); };
        } catch (e) { resolve(); }
    });
    function missionIdbDelete(id) {
        if (!missionDB) return;
        try {
            const tx = missionDB.transaction(['missions', 'meta'], 'readwrite');
            tx.objectStore('missions').delete(id); tx.objectStore('meta').delete(id);
        } catch (e) {}
    }
    // Read one preloaded mission's stored record back from IndexedDB by id, resolving null if absent.
    function missionIdbGet(id) {
        return new Promise(resolve => {
            if (!missionDB) return resolve(null);
            try {
                const rq = missionDB.transaction('missions').objectStore('missions').get(id);
                rq.onsuccess = () => resolve(rq.result || null);
                rq.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }
    // Write-through save + prune: the oldest stored missions past the cap leave IndexedDB (an
    // in-memory copy, if the session holds one, stays usable until reload).
    function savePreloadedMission(id, rec) {
        preloadedMissions.set(id, rec);
        missionStoreReady.then(() => {
            if (!missionDB) return;
            try {
                const tx = missionDB.transaction(['missions', 'meta'], 'readwrite');
                tx.objectStore('missions').put(rec, id);
                tx.objectStore('meta').put({ missionId: id, stormName: (rec.mission && rec.mission.storm_name) || '', isNc: rec.isNc, uploaded: !!rec.uploaded, savedAt: Date.now() }, id);
                const listRq = tx.objectStore('meta').getAll();
                listRq.onsuccess = () => {
                    const metas = (listRq.result || []).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
                    metas.slice(0, Math.max(0, metas.length - PRELOADED_STORE_MAX)).forEach(m => {
                        missionIdbDelete(m.missionId);
                        const stub = preloadedMissions.get(m.missionId);
                        if (stub && !stub.parsed) { preloadedMissions.delete(m.missionId); updatePreloadedSelect(); }
                    });
                };
            } catch (e) {}
        });
    }
    // Startup: list what the store already holds as light stubs (newest flight first, matching
    // the picker's order); rows stay on disk until opened.
    missionStoreReady.then(() => {
        // Seed the picker's label/disabled state up front: with nothing to rehydrate the callbacks
        // below never fire, and the empty store must still read "(no already loaded missions)".
        updatePreloadedSelect();
        if (!missionDB) return;
        try {
            const rq = missionDB.transaction('meta').objectStore('meta').getAll();
            rq.onsuccess = () => {
                (rq.result || []).sort((a, b) => (preloadedDateKey(b.missionId, null) - preloadedDateKey(a.missionId, null)) || ((b.savedAt || 0) - (a.savedAt || 0))).forEach(m => {
                    if (!preloadedMissions.has(m.missionId))
                        preloadedMissions.set(m.missionId, { mission: { mission_id: m.missionId, storm_name: m.stormName }, isNc: m.isNc, uploaded: !!m.uploaded });
                });
                if (preloadedMissions.size) updatePreloadedSelect();
                // uploads saved before they had a name pick one up now
                (rq.result || []).forEach(m => { if (m.uploaded && !m.stormName) nameUploadedMission(m.missionId); });
            };
        } catch (e) {}
    });

    // Previously-loaded-missions picker (custom popover, see index.html #loadedPickerPanel). Each row
    // is a name button (opens the flight) plus a red × that removes just that flight from this device.
    let loadedPickerSelectedId = '';   // mission whose row shows active + names the button, '' = none

    function loadedPickerRowLabel(id, rec) {
        const tag = rec.uploaded ? ' (uploaded)' : (rec.isNc ? '' : ' (preview)');
        return `${id}${(rec.mission && rec.mission.storm_name) ? ' · ' + rec.mission.storm_name : ''}${tag}`;
    }

    // flight-date sort key: start_unix when the record carries it, else the YYYYMMDD leading a
    // mission id, else 0 (flights with no readable date keep their insertion order at the end)
    function preloadedDateKey(id, rec) {
        const su = rec && rec.mission && rec.mission.start_unix;
        if (su) return su;
        const m = /^(\d{4})(\d{2})(\d{2})/.exec(id || '');
        return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 : 0;
    }

    function renderLoadedPickerPanel() {
        const listEl = document.getElementById('loadedPickerList'); if (!listEl) return;
        if (preloadedMissions.size === 0) { listEl.innerHTML = '<div class="loaded-pick-empty">No flights loaded yet.</div>'; return; }
        let html = '';
        // newest flight first, by flight date rather than by when it was preloaded
        [...preloadedMissions.entries()]
            .sort((a, b) => preloadedDateKey(b[0], b[1]) - preloadedDateKey(a[0], a[1]))
            .forEach(([id, rec]) => {
                const active = id === loadedPickerSelectedId;
                html += `<div class="loaded-pick-row${active ? ' active' : ''}">`
                     +  `<button type="button" class="loaded-pick-open" data-open="${escapeHtml(id)}" title="Open ${escapeHtml(id)}">${escapeHtml(loadedPickerRowLabel(id, rec))}</button>`
                     +  `<button type="button" class="loaded-pick-x" data-remove="${escapeHtml(id)}" title="Remove this flight from this device" aria-label="Remove ${escapeHtml(id)}">×</button>`
                     +  `</div>`;
            });
        listEl.innerHTML = html;
    }

    // drives the custom picker (button label, enabled state, and panel rows) from the preloaded set.
    function updatePreloadedSelect(selectedId) {
        if (selectedId !== undefined) loadedPickerSelectedId = selectedId || '';
        if (!preloadedMissions.has(loadedPickerSelectedId)) loadedPickerSelectedId = '';
        const btn = document.getElementById('loadedPickerBtn');
        const lbl = document.getElementById('loadedPickerLabel');
        if (btn) btn.disabled = preloadedMissions.size === 0;
        if (lbl) {
            const rec = loadedPickerSelectedId ? preloadedMissions.get(loadedPickerSelectedId) : null;
            lbl.textContent = rec ? loadedPickerRowLabel(loadedPickerSelectedId, rec)
                : (preloadedMissions.size === 0 ? '(no already loaded missions)' : 'Previously Loaded Missions...');
        }
        renderLoadedPickerPanel();
    }

    // storm names for flights uploaded by hand. data/mission-names.json ships with the app (mission id
    // to storm name and flight date, built from the archive's storm lists and added to by hand), so a
    // name shows with no network. a mission missing from it is looked up in that year's archive storm
    // lists while the api is online, and the answer is kept on this device.
    const MISSION_NAME_CACHE_KEY = 'aocMissionNames';
    let missionNamesDb = null;
    const missionNameYearScans = new Map();   // year -> promise of { mission id: storm name } from the archive
    function loadMissionNamesDb() {
        if (!missionNamesDb) missionNamesDb = fetch('data/mission-names.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
        return missionNamesDb;
    }
    function missionNameKey(id) {
        const m = /^(\d{8})([A-Za-z])(\d+)/.exec(id || '');
        return m ? m[1] + m[2].toUpperCase() + m[3] : '';
    }
    function scanArchiveYearForNames(year) {
        if (!missionNameYearScans.has(year)) missionNameYearScans.set(year, (async () => {
            const names = {};
            const storms = ((await reconApiJson('/v1/recon/' + year)) || {}).storms || [];
            for (const s of storms) {
                const data = await reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(s.storm_name)).catch(() => null);
                ((data && data.missions) || []).forEach(x => { names[x.mission_id] = s.storm_name; });
            }
            return names;
        })().catch(() => { missionNameYearScans.delete(year); return {}; }));
        return missionNameYearScans.get(year);
    }
    async function lookupMissionName(id) {
        const key = missionNameKey(id);
        if (!key) return '';
        const db = await loadMissionNamesDb();
        if (db[key] && db[key].storm) return db[key].storm;
        let cache = {};
        try { cache = JSON.parse(localStorage.getItem(MISSION_NAME_CACHE_KEY) || '{}') || {}; } catch (e) {}
        if (cache[key]) return cache[key];
        if (typeof isReconApiDown === 'function' && isReconApiDown()) return '';
        const name = (await scanArchiveYearForNames(key.slice(0, 4)))[key] || '';
        if (name) { cache[key] = name; try { localStorage.setItem(MISSION_NAME_CACHE_KEY, JSON.stringify(cache)); } catch (e) {} }
        return name;
    }
    // gives an uploaded flight its storm name once it is known: on its Previously Loaded row, in the
    // stored record, and on the open flight's id, the way an archive load reads "id (Storm)"
    function nameUploadedMission(id) {
        lookupMissionName(id).then(name => {
            const rec = preloadedMissions.get(id);
            if (!name || !rec || !rec.mission || rec.mission.storm_name) return;
            rec.mission.storm_name = name;
            missionStoreReady.then(() => {
                if (!missionDB) return;
                try {
                    const tx = missionDB.transaction(['missions', 'meta'], 'readwrite');
                    const full = tx.objectStore('missions').get(id);
                    full.onsuccess = () => { const r = full.result; if (r && r.mission) { r.mission.storm_name = name; tx.objectStore('missions').put(r, id); } };
                    const meta = tx.objectStore('meta').get(id);
                    meta.onsuccess = () => { const m = meta.result; if (m) { m.stormName = name; tx.objectStore('meta').put(m, id); } };
                } catch (e) {}
            });
            updatePreloadedSelect();
            if (flightMetaData && flightMetaData.id === id) {
                flightMetaData.id = `${id} (${name})`;
                if (typeof updateMissionHeader === 'function') updateMissionHeader();
            }
        });
    }

    // A flight uploaded through the main drop zone joins the previously-loaded list exactly like
    // a preload-modal upload: keyed by base filename, saved on-device, no archive metadata.
    function registerUploadedFlight(fileName, parsed, isNc) {
        const id = fileName.replace(/\.(txt|nc)$/i, '');
        const dm = id.match(/^(\d{4})(\d{2})(\d{2})([a-zA-Z])?/);
        const tail = dm && dm[4] ? dm[4].toUpperCase() : '';
        const aircraft = { H: 'NOAA42 (WP-3D Orion)', I: 'NOAA43 (WP-3D Orion)', N: 'NOAA49 (Gulfstream IV-SP)' }[tail] || '';
        savePreloadedMission(id, {
            mission: { mission_id: id, storm_name: '', flight_date: dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : '', aircraft },
            parsed, isNc, storm: null, uploaded: true
        });
        updatePreloadedSelect(id);   // the fresh upload reads as the picker's active row
        nameUploadedMission(id);
    }

    // Puts the archive Year -> Storm -> Flight cascade back to blank (the year change handler
    // empties the downstream selects), so a manually uploaded flight never shows the archive
    // pickers still set to some earlier mission.
    function resetArchiveCascade() {
        const yearSel = document.getElementById('reconYearSelect');
        if (yearSel && yearSel.value) { yearSel.value = ''; yearSel.dispatchEvent(new Event('change')); }
        const search = document.getElementById('missionSearchInput'); if (search) search.value = '';
        setReconStatus('Search for a flight or upload one yourself.');
    }

    function positionLoadedPicker() {
        const panel = document.getElementById('loadedPickerPanel'), btn = document.getElementById('loadedPickerBtn');
        if (!panel || !btn || panel.classList.contains('hidden')) return;
        const r = btn.getBoundingClientRect();
        panel.style.top = (r.bottom + 4) + 'px';
        panel.style.left = r.left + 'px';
        panel.style.right = 'auto';
        panel.style.width = Math.max(220, r.width) + 'px';
    }
    function openLoadedPicker() {
        const panel = document.getElementById('loadedPickerPanel'); if (!panel) return;
        renderLoadedPickerPanel();
        panel.classList.remove('hidden');
        panel.scrollTop = 0;
        positionLoadedPicker();
    }
    function closeLoadedPicker() { const p = document.getElementById('loadedPickerPanel'); if (p) p.classList.add('hidden'); }

    // Remove one flight from this device: drop it from the session map and IndexedDB, then re-render.
    function removePreloadedMission(id) {
        if (!preloadedMissions.has(id)) return;
        preloadedMissions.delete(id);
        missionIdbDelete(id);
        if (loadedPickerSelectedId === id) loadedPickerSelectedId = '';
        updatePreloadedSelect();
        if (preloadedMissions.size === 0) closeLoadedPicker();
        if (typeof setReconStatus === 'function') setReconStatus('Removed ' + id + ' from the loaded flights list.');
    }

    async function preloadReconMission(missionId, statusFn) {
        const status = statusFn || setReconStatus;
        if (preloadedMissions.has(missionId)) { status(missionId + ' is already loaded.'); return true; }
        status('Batch loading ' + missionId + ' in the background...');
        try {
            const mission = await reconApiJson('/v1/recon/mission/' + encodeURIComponent(missionId));
            if (!mission.obs || mission.obs.length === 0) throw new Error('mission has no observations');
            // Full resolution only: no decimated-preview fallback (see loadReconMission). A download
            // or parse failure propagates to the outer catch, so the mission is not saved as a preview.
            const buf = await fetchArrayBufferWithProgress(
                RECON_API_BASE + '/v1/recon/mission/' + encodeURIComponent(missionId) + '/download',
                (r, t) => status('Batch loading ' + missionId + '... ' + Math.round(r / t * 100) + '%'));
            const parsed = await parseFlightSource(buf);
            if (!parsed.rows.length) throw new Error('no usable rows');
            const isNc = true;
            let storm = null;
            try { storm = await fetchStormTrackData(mission); } catch (e) { }
            savePreloadedMission(missionId, { mission, parsed, isNc, storm });
            updatePreloadedSelect();
            status('Loaded ' + missionId + '. Pick it from the Previously Loaded Missions list to open it instantly.');
            return true;
        } catch (e) {
            status('Could not load ' + missionId + ' (' + e.message + ').');
            return false;
        }
    }

    // Open a preloaded mission: no download, no parse. A stored-only stub from a previous visit
    // pulls its record out of IndexedDB first, then applies like a session-cached one.
    async function openPreloadedMission(missionId) {
        // The preloaded list rehydrates from IndexedDB while later script files are still
        // loading, so on a slow connection a stub can be opened before the playback engine
        // (js/18-engine.js and beyond) has executed; wait out the page load first.
        if (document.readyState !== 'complete') await new Promise(r => window.addEventListener('load', r, { once: true }));
        let rec = preloadedMissions.get(missionId); if (!rec) return;
        setFlightLoading(true);   // skeletons until the stored flight is applied
        if (!rec.parsed) {
            setReconStatus('Opening ' + missionId + ' from the browser cache...');
            const stored = await missionIdbGet(missionId);
            if (!stored || !stored.parsed) {
                setReconStatus('The stored copy of ' + missionId + ' is gone, so batch load it again.');
                preloadedMissions.delete(missionId); missionIdbDelete(missionId); updatePreloadedSelect();
                setFlightLoading(false);
                return;
            }
            rec = stored; preloadedMissions.set(missionId, rec);
        }
        // A record saved before full resolution was mandatory holds only the decimated preview
        // (isNc falsy, the same test the "(preview)" tag uses); re-fetch it at full resolution
        // rather than reopening the sparse copy. Uploaded files have no archive source, so they open
        // as stored.
        if (!rec.uploaded && !rec.isNc) { return loadReconMission(missionId); }
        const mission = rec.mission;
        clearLoadedMedia();
        flightMetaData = { id: mission.storm_name ? `${mission.mission_id} (${mission.storm_name})` : mission.mission_id, date: mission.flight_date || 'Unknown', aircraft: missionAircraftInfo(mission).aircraft || 'Unknown' };
        try {
            applyParsedFlight(rec.parsed);
        } catch (e) {
            setReconStatus('Could not open ' + missionId + ' (' + e.message + ').');
            setFlightLoading(false);
            return;
        }
        isNcFile = rec.isNc;
        updatePreloadedSelect(missionId);   // reflect the opened flight as the picker's active row + label
        if (rec.uploaded) {
            // An uploaded file is not an archive mission: no share link, no source URL, no storm track.
            reconArchiveMeta = null;
            updateMissionHeader();
            refreshStormTrackDisplay();
            setReconStatus('Opened ' + mission.mission_id + ' (' + allParsedData.length + ' samples).');
            return;
        }
        reconArchiveMeta = { missionId: mission.mission_id, stormName: mission.storm_name, stormId: mission.storm_id, aircraft: mission.aircraft, tailNum: mission.tail_num, sourceUrl: mission.source_url };
        updateMissionHeader();
        try { const u = new URL(window.location.href); u.searchParams.set('mission', mission.mission_id); u.searchParams.delete('t'); u.searchParams.delete('view'); history.replaceState(null, '', u); } catch (e) {}
        if (mission.source_url) { reconSourceLink.href = mission.source_url; reconSourceLink.classList.remove('hidden'); }
        stormTrackPoints = rec.storm ? rec.storm.points : [];
        stormTrackMeta = rec.storm ? rec.storm.meta : null;
        refreshStormTrackDisplay();
        setReconStatus('Opened ' + mission.mission_id + ' (' + allParsedData.length + ' samples).');
    }

    // shared archive season picker
    // The Batch Load modal and the Pre-Cache Satellite Imagery modal both need the same
    // the Year -> Storm -> Flight tree over the archive, so it is defined out here and not inside
    // either wire-up. They differ only in what an already-loaded mission means: Batch Load has
    // nothing left to do for one (locks it), pre-cache still has its imagery to fetch (leaves it
    // selectable, and it costs no download).
    const reconSeasonCache = {};   // year -> [{ name, missions }] storm groups, fetched once per season

    // Season storm groups, newest storm first (by each storm's latest mission), missions
    // newest first within a group, matching the archive dropdowns.
    async function reconFetchSeasonGroups(year) {
        if (reconSeasonCache[year]) return reconSeasonCache[year];
        let groups;
        if (year === reconYearSelect.value && Object.keys(reconMissionListCache).length) {
            // the archive dropdowns already prefetched this season's lists (newest first)
            groups = Object.entries(reconMissionListCache).map(([name, missions]) => ({ name, missions }));
        } else {
            const data = await reconApiJson('/v1/recon/' + year);
            const storms = (data && data.storms) || [];
            const lists = await Promise.all(storms.map(s =>
                reconApiJson('/v1/recon/' + year + '/' + encodeURIComponent(s.storm_name)).catch(() => null)));
            groups = storms.map((s, i) => {
                const ms = ((lists[i] && lists[i].missions) || []).slice().sort((a, b) => (b.start_unix || 0) - (a.start_unix || 0));
                return { name: s.storm_name, missions: ms };
            }).filter(g => g.missions.length);
        }
        groups.sort((a, b) => ((b.missions[0].start_unix || 0) - (a.missions[0].start_unix || 0)) || a.name.localeCompare(b.name));
        reconSeasonCache[year] = groups;
        return groups;
    }

    function reconChecksNote(container, text) {
        if (!container) return;
        container.innerHTML = '';
        const note = document.createElement('div');
        note.className = 'text-faint';
        note.textContent = text;
        container.appendChild(note);
    }

    // One block per storm: a group checkbox toggling the whole storm, missions in a two-column
    // grid beneath it. opts.lockLoaded checks + disables missions already on the device;
    // opts.loadedTag is the suffix marking those; opts.checkId pre-checks one mission.
    function reconRenderSeasonChecks(container, groups, opts) {
        const o = opts || {};
        if (!container) return;
        container.innerHTML = '';
        if (!groups.length) { reconChecksNote(container, 'No archived recon flights found for this season.'); return; }
        groups.forEach(gr => {
            const block = document.createElement('div');
            const head = document.createElement('label');
            head.className = 'flex items-center gap-2 cursor-pointer font-semibold text-muted';
            const all = document.createElement('input');
            // Marked so mission-collecting selectors can exclude it: it carries no mission id (a
            // valueless checkbox reads as "on"), it only toggles the storm's mission boxes.
            all.type = 'checkbox'; all.className = 'accent-accent recon-storm-all';
            const title = document.createElement('span');
            title.textContent = gr.name;
            const meta = document.createElement('span');
            meta.className = 'text-faint font-normal';
            const dspan = reconDateSpan(gr.missions);
            meta.textContent = `(${gr.missions.length} flight${gr.missions.length === 1 ? '' : 's'}${dspan ? ', ' + dspan : ''})`;
            head.appendChild(all); head.appendChild(title); head.appendChild(meta);
            const grid = document.createElement('div');
            grid.className = 'grid grid-cols-2 gap-x-3 pl-5 mt-0.5';
            gr.missions.forEach(m => {
                const onDevice = preloadedMissions.has(m.mission_id);
                const lock = !!o.lockLoaded && onDevice;
                const lbl = document.createElement('label');
                lbl.className = 'flex items-center gap-2 cursor-pointer min-w-0';
                const cb = document.createElement('input');
                cb.type = 'checkbox'; cb.value = m.mission_id; cb.className = 'accent-accent flex-none';
                if (lock) { cb.checked = true; cb.disabled = true; }
                else if (o.checkId && m.mission_id === o.checkId) cb.checked = true;
                const span = document.createElement('span');
                span.className = 'truncate';
                const tag = onDevice ? (o.loadedTag || ' (loaded)') : '';
                const ai = missionAircraftInfo(m);
                span.textContent = `${m.mission_id} · ${ai.tail || ai.aircraft} · ${m.obs_count} obs${tag}`;
                span.title = `${m.flight_date} · ${ai.aircraft || ai.tail} · ${m.obs_count} obs`;
                lbl.appendChild(cb); lbl.appendChild(span);
                grid.appendChild(lbl);
            });
            all.addEventListener('change', () => {
                grid.querySelectorAll('input[type=checkbox]:not(:disabled)').forEach(cb => { cb.checked = all.checked; });
            });
            block.appendChild(head); block.appendChild(grid);
            container.appendChild(block);
        });
    }

    // Fill a modal's own season <select> from the archive's year list, so it works with nothing
    // picked in the archive cascade. Idempotent, safe to call on every open.
    async function reconFillSeasonYears(sel) {
        if (!sel) return;
        await reconYearsReady;
        if (sel.options.length <= 1) {
            sel.innerHTML = '<option value="">Year...</option>';
            [...reconYearSelect.options].slice(1).forEach(o => {
                const opt = document.createElement('option'); opt.value = o.value; opt.textContent = o.value;
                sel.appendChild(opt);
            });
        }
        if (!sel.value && reconYearSelect.value) sel.value = reconYearSelect.value;
    }

    // Archive missions carry flight_date; every mission id also starts YYYYMMDD, so fall back to that.
    function reconMissionDate(mission, missionId) {
        if (mission && mission.flight_date) return mission.flight_date;
        const m = String(missionId || '').match(/^(\d{4})(\d{2})(\d{2})/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : 'Unknown';
    }

    // Track + flight date for an archived mission, for callers that need only its geometry. Reuses
    // the on-device copy when there is one, including a post-reload stub whose record is still whole
    // in IndexedDB. Does not store what it downloads, so caching imagery cannot evict a batch-loaded
    // mission out of the PRELOADED_STORE_MAX slots.
    async function reconRowsForMission(missionId, onProgress) {
        const note = onProgress || (() => {});
        let rec = preloadedMissions.get(missionId);
        if (rec && !rec.parsed) rec = (await missionIdbGet(missionId)) || rec;
        if (rec && rec.parsed && rec.parsed.rows && rec.parsed.rows.length) {
            return { rows: rec.parsed.rows, date: reconMissionDate(rec.mission, missionId) };
        }
        const mission = await reconApiJson('/v1/recon/mission/' + encodeURIComponent(missionId));
        let parsed;
        try {
            const buf = await fetchArrayBufferWithProgress(
                RECON_API_BASE + '/v1/recon/mission/' + encodeURIComponent(missionId) + '/download',
                (r, t) => note(`Reading ${missionId}... ${Math.round(r / t * 100)}%`));
            parsed = await parseFlightSource(buf);
            if (!parsed.rows.length) throw new Error('no usable rows');
        } catch (e) {
            parsed = await parseFlightSource(reconObsToTsv(mission));   // decimated preview fallback
        }
        return { rows: parsed.rows, date: reconMissionDate(mission, missionId) };
    }

    (function wirePreload() {
        const modal = document.getElementById('preloadModal');
        const checksBox = document.getElementById('preloadMissionChecks');
        const fill = document.getElementById('preloadFill');
        const statusEl = document.getElementById('preloadModalStatus');
        const startBtn = document.getElementById('preloadStartBtn');
        const yearSel = document.getElementById('preloadYearSelect');
        let preloadRunning = false;
        const setModalStatus = msg => { if (statusEl) statusEl.textContent = msg || ''; };
        let preloadListReq = 0;        // guards a slow season fetch against a newer pick

        const checksNote = text => reconChecksNote(checksBox, text);

        async function loadSeasonIntoModal(year) {
            const req = ++preloadListReq;
            if (!year) { checksNote('Pick a season above; its storms and missions appear here.'); return; }
            checksNote('Loading the ' + year + ' season...');
            try {
                const groups = await reconFetchSeasonGroups(year);
                if (req !== preloadListReq) return;
                // Already-loaded missions are locked here: batch loading one again is a no-op.
                reconRenderSeasonChecks(checksBox, groups, {
                    lockLoaded: true, loadedTag: ' (loaded)', checkId: reconMissionSelect.value
                });
            } catch (e) {
                if (req === preloadListReq) checksNote('Could not load ' + year + ' (' + e.message + ').');
            }
        }

        // The modal carries its own season selector (filled from the same year list as the
        // archive), so preloading works with nothing picked in the archive cascade.
        async function openPreloadModal() {
            if (!modal || !checksBox) return;
            if (fill) fill.style.width = '0%';
            setModalStatus(preloadRunning ? 'A batch load is running...' : 'Check the missions to load.');
            modal.style.display = 'flex';
            await reconFillSeasonYears(yearSel);
            if (isReconApiDown()) {
                if (yearSel) yearSel.disabled = true;
                if (startBtn) startBtn.disabled = true;   // nothing to download offline; steer users to the file picker
                checksNote('The recon archive is unreachable, so seasons cannot be listed, though uploaded files still load normally.');
                return;
            }
            if (yearSel) yearSel.disabled = false;
            if (startBtn && !preloadRunning) startBtn.disabled = false;
            loadSeasonIntoModal(yearSel ? yearSel.value : '');
        }

        // Sequential parse + store of user-picked flight files, the offline counterpart to the
        // archive checkboxes. Each file becomes a preloaded record keyed by its base filename.
        async function preloadUploadedFiles(files) {
            const list = [...files].filter(f => /\.(txt|nc)$/i.test(f.name));
            if (!list.length) { setModalStatus('No .txt or .nc files picked.'); return; }
            let ok = 0;
            for (let i = 0; i < list.length; i++) {
                const f = list[i];
                const id = f.name.replace(/\.(txt|nc)$/i, '');
                setModalStatus(`(${i + 1}/${list.length}) Parsing ${f.name}...`);
                try {
                    const isNc = /\.nc$/i.test(f.name);
                    // fold each file's own parse fraction into the bar so it advances smoothly within a
                    // file (the worker reports how far it is through the decode, row building, and parse).
                    const parsed = await parseFlightSource(isNc ? await f.arrayBuffer() : await f.text(), (p, fromNc) => {
                        const frac = parseProgressFraction(p, fromNc);
                        if (fill) fill.style.width = Math.round((i + frac) / list.length * 100) + '%';
                    });
                    if (!parsed.rows.length) throw new Error('no usable rows');
                    const dm = id.match(/^(\d{4})(\d{2})(\d{2})([a-zA-Z])?/);
                    const tail = dm && dm[4] ? dm[4].toUpperCase() : '';
                    const aircraft = { H: 'NOAA42 (WP-3D Orion)', I: 'NOAA43 (WP-3D Orion)', N: 'NOAA49 (Gulfstream IV-SP)' }[tail] || '';
                    savePreloadedMission(id, {
                        mission: { mission_id: id, storm_name: '', flight_date: dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : '', aircraft },
                        parsed, isNc, storm: null, uploaded: true
                    });
                    updatePreloadedSelect();
                    nameUploadedMission(id);
                    ok++;
                } catch (e) {
                    setModalStatus(`(${i + 1}/${list.length}) Could not preload ${f.name} (${e.message}).`);
                }
                if (fill) fill.style.width = Math.round((i + 1) / list.length * 100) + '%';
            }
            setModalStatus(`Done: ${ok}/${list.length} uploaded file${list.length === 1 ? '' : 's'} preloaded, and they stay on this device and open from Previously Loaded Missions.`);
        }

        // Sequential download + parse of everything checked; closing the modal lets it keep
        // running in the background (progress stays visible in the archive status line).
        async function runPreload() {
            if (preloadRunning) { setModalStatus('A batch load is already running.'); return; }
            const ids = [...checksBox.querySelectorAll('input[type=checkbox]:checked:not(:disabled):not(.recon-storm-all)')].map(cb => cb.value);
            if (!ids.length) { setModalStatus('Nothing checked.'); return; }
            preloadRunning = true; if (startBtn) startBtn.disabled = true;
            let ok = 0;
            for (let i = 0; i < ids.length; i++) {
                const good = await preloadReconMission(ids[i], msg => { setModalStatus(`(${i + 1}/${ids.length}) ${msg}`); setReconStatus(msg); });
                if (good) ok++;
                if (fill) fill.style.width = Math.round((i + 1) / ids.length * 100) + '%';
            }
            preloadRunning = false; if (startBtn) startBtn.disabled = false;
            setModalStatus(`Done: ${ok}/${ids.length} preloaded, and they stay on this device and open instantly from Previously Loaded Missions.`);
            setReconStatus(`Preloaded ${ok}/${ids.length} missions.`);
            if (yearSel && yearSel.value) loadSeasonIntoModal(yearSel.value);   // relist so finished missions show checked and locked
        }

        const btn = document.getElementById('reconPreloadBtn');
        if (btn) btn.addEventListener('click', openPreloadModal);
        const fileInput = document.getElementById('preloadFileInput');
        if (fileInput) fileInput.addEventListener('change', () => {
            if (fileInput.files.length) preloadUploadedFiles(fileInput.files);
            fileInput.value = '';
        });
        if (yearSel) yearSel.addEventListener('change', () => loadSeasonIntoModal(yearSel.value));
        if (startBtn) startBtn.addEventListener('click', runPreload);
        ['preloadCloseX', 'preloadCloseBtn'].forEach(id => {
            const b = document.getElementById(id);
            if (b) b.addEventListener('click', () => { if (modal) modal.style.display = 'none'; });
        });
        // previously-loaded-missions custom picker: toggle the popover, open a flight on a row click,
        // remove one on its red × (see updatePreloadedSelect / renderLoadedPickerPanel above).
        const pickBtn = document.getElementById('loadedPickerBtn');
        const pickPanel = document.getElementById('loadedPickerPanel');
        const pickList = document.getElementById('loadedPickerList');
        if (pickBtn) pickBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (pickPanel && pickPanel.classList.contains('hidden')) openLoadedPicker(); else closeLoadedPicker();
        });
        if (pickList) pickList.addEventListener('click', (e) => {
            const rm = e.target.closest('[data-remove]');
            if (rm) { e.stopPropagation(); removePreloadedMission(rm.getAttribute('data-remove')); return; }
            const op = e.target.closest('[data-open]');
            if (op) { closeLoadedPicker(); openPreloadedMission(op.getAttribute('data-open')); }
        });
        document.addEventListener('mousedown', (e) => {
            if (!pickPanel || pickPanel.classList.contains('hidden')) return;
            if (pickPanel.contains(e.target) || (pickBtn && pickBtn.contains(e.target))) return;
            closeLoadedPicker();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLoadedPicker(); });
        window.addEventListener('resize', positionLoadedPicker);
        window.addEventListener('scroll', positionLoadedPicker, true);
    })();
