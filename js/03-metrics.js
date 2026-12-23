/* Mission Visualizer, metric definitions + map/measure state
   Part of index.html, split into modules so a failure in one file does not break the others.
   Loaded as a classic (non-module) script; all parts share one global scope, in order. */

    let scene3D, camera3D, renderer3D, controls3D;
    let planeGroup3D, trackArrow3D, headingArrow3D;
    let threeMapGroup = new THREE.Group();
    let threeMarkersGroup = new THREE.Group();
    let threeDInitialized = false;

    // chart typography. the same family the page uses, named here because Chart.js needs a
    // font stack as a plain string and cannot read the css token in css/app.css.
    const CHART_FONT_MONO = '"Nunito Sans", "Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
    const CHART_FONT_SANS = '"Nunito Sans", "Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif';

    // chart series colors: equal-weight lines, no gradient fills. okabe-ito colors, which stay distinct
    // for the common color vision deficiencies, assigned so the series sharing one fixed chart all differ
    // (vermillion, blue, orange, sky blue, reddish purple, bluish green; the set's yellow vanishes on the
    // light panels and its black would read as the page ink). one color per metric, so a custom graph can still pair two metrics
    // that share a color.
    // rate marks a metric that changes faster than the 1 Hz data shows: 'fst' when the FST file has it
    // at a higher rate, '1hz' when it is recorded only at 1 Hz. charts that plot one carry a note.
    const METRIC_DEFS = {
        'pAlt': { label: 'Press Altitude (m)', color: '#0072B2', yAxisID: 'y' },
        'gpsAlt': { label: 'GPS Altitude (m)', color: '#E69F00', yAxisID: 'y' },
        'radAlt': { label: 'Radar Altitude (m)', color: '#009E73', yAxisID: 'y' },
        'dValue': { label: 'D-Value (m)', color: '#CC79A7', yAxisID: 'y' },
        'sfcPr': { label: 'Surface Press (mb)', color: '#0072B2', yAxisID: 'y' },
        'tempr': { label: 'Ambient Temp (°C)', color: '#D55E00', yAxisID: 'y1' },
        'dewpt': { label: 'Dew Point (°C)', color: '#0072B2', yAxisID: 'y1' },
        'tas': { label: 'TAS (kt)', color: '#E69F00', yAxisID: 'y1' },
        'ias': { label: 'IAS (kt)', color: '#CC79A7', yAxisID: 'y1' },
        'windSpd': { label: 'Wind Speed (kt)', color: '#56B4E9', yAxisID: 'y1', rate: '1hz' },
        'driftAngle': { label: 'Drift Angle (Deg)', color: '#E69F00', yAxisID: 'y1' },
        'th': { label: 'True Heading (Deg)', color: '#0072B2', yAxisID: 'y1' },
        'gTrack': { label: 'Ground Track (Deg)', color: '#009E73', yAxisID: 'y1' },
        'pitch': { label: 'Pitch (°)', color: '#D55E00', yAxisID: 'y1', rate: 'fst' },
        'roll': { label: 'Roll (°)', color: '#0072B2', yAxisID: 'y1', rate: 'fst' },
        'alpha': { label: 'Alpha (AOA °)', color: '#E69F00', yAxisID: 'y1', rate: 'fst' },
        'beta': { label: 'Beta (Slip °)', color: '#CC79A7', yAxisID: 'y1', rate: 'fst' },
        'vtWnd': { label: 'Vert Wind (m/s)', color: '#D55E00', yAxisID: 'y1', rate: '1hz' },
        'accZ': { label: 'Vertical Accel (m/s²)', color: '#0072B2', yAxisID: 'y1', rate: 'fst' },
        'acVs': { label: 'Aircraft Vert Speed (m/s)', color: '#009E73', yAxisID: 'y1' },
        'loadFactor': { label: 'Load Factor (g)', color: '#CC79A7', yAxisID: 'yG', rate: 'fst' },
        'mixRate': { label: 'Mixing Ratio (g/kg)', color: '#009E73', yAxisID: 'y1' },
        'thetaE': { label: 'Theta E (K)', color: '#CC79A7', yAxisID: 'y1' },
        'pressure': { label: 'Static Press (mb)', color: '#E69F00', yAxisID: 'y' }
    };

    let customCharts = {}; 
    let masterChartInstance = null;
    let animationFrameId = null;
    let videoLoaded = false;
    let videoStartSeconds = 0;
    let lastTickTime = 0;
    let videoPlaybackAccumulator = 0;

    let mapScale = 1, mapOffsetX = 0, mapOffsetY = 0;
    let isDraggingMap = false, dragStartX = 0, dragStartY = 0;
    let followAircraft2D = true;   // 2D map keeps the plane centered until the user pans/zooms away
    let playbackAccumulator = 0;
    let speeds = [1, 2, 4, 8, 16, 32, 64, 128];
    let currentSpeedIdx = 0;
    // Fastest speed the loaded MMR video is driven by raising playbackRate; Chromium accepts up
    // to 16x and drops frames as needed to keep up with the clock. A decoder that cannot keep up with a high rate
    // stalls the video clock (and both players with it), so the engine's stall watchdog
    // (masterSyncEngineTick) demotes this ceiling to 4 and higher speeds advance by seek-stepping
    // instead. A newly loaded video resets it: each file gets its own decoder judgment.
    let nativePlaybackCeiling = 16;
    let plotMinLon, plotMaxLon, plotMinLat, plotMaxLat, deltaLon, deltaLat;
    let lonDomainCenter = 0;   // 0 for normal flights; the flight's circular-mean lon for dateline crossers (see wrapLon)

    let isMeasuring = false, measureShape = 'polygon', measurePointsGeo = [], drawnShapes = [], liveMouseGeo = null;
    const EARTH_RADIUS_NM = 3440.065;

    let isScrubbing = false, activeScrubChart = null, wasPlayingBeforeScrub = false;
    let hasInitialSyncOccurred = false, scrubSyncTimeout = null, forceOcrSyncNextTick = false;
    let isManualSyncRequest = false, scrubDebounceTimer = null;
    // Auto-Sync hysteresis: once a good lock exists, a re-sync that disagrees must show the SAME new
    // offset across several scans (pendingSyncCount) before it replaces the lock, so a momentary
    // OCR mispick cannot abruptly ruin an alignment that was consistently good.
    let pendingSyncBase = null, pendingSyncCount = 0;
    let isDraggingShape = false, lastDragGeo = null;
    let draggingShapeIndex = -1, hoveredShapeIndex = -1, measureButtons = [], measureClickHandled = false;
