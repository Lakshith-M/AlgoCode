/* ═══════════════════════════════════════════════════════
   AlgoCode — Application Logic
   ═══════════════════════════════════════════════════════ */

// ─── State ───
let pyodide = null;
let editor  = null;

let gridRows = 25;
let gridCols = 25;
let gridState = [];       // 2D array: 0 = empty, 1 = wall
let cellElements = [];    // 2D array of DOM elements
let startNode = [1, 1];
let goalNode  = [23, 23];

let arenaMode = localStorage.getItem('algocode-mode') || 'continuous'; // 'continuous' | 'grid'
let worldWidth = 100;
let worldHeight = 100;
let cStart = { x: 10, y: 10 };
let cGoal = { x: 90, y: 90 };
let cObstacles = []; // {type:'circle',x,y,r} | {type:'rect',x,y,w,h} | {type:'stroke',points:[{x,y}],radius}
let cTool = 'brush';
let cShowGridlines = true;
let cIsDrawing = false;
let cDragStart = null;
let cDragCurrent = null;
let cActiveStroke = null;
let cRenderScheduled = false;

// Continuous visualization overlays
let cVisited = [];
let cOpen = [];
let cClosed = [];
let cEdges = [];
let cRefPath = [];
let cExtraPoints = [];
let cExtraLines = [];
let cTrajectory = [];
let cVehicle = null; // { x, y, theta, steer, v, acc, lookahead }
let cTravelledDist = 0;

let currentTool = 'wall';

let isWeightsEnabled = false;

document.getElementById('btn-toggle-weights')?.addEventListener('change', (e) => {
    isWeightsEnabled = e.target.checked;
    const terrainBar = document.getElementById('terrain-toolbar');
    if (isWeightsEnabled) {
        terrainBar.classList.remove('hidden');
        if (!currentTool.startsWith('weight-')) {
            document.querySelector('.btn-tool[data-tool="weight-1"]').click();
        }
        
        // Scatter some initial weights if the grid has no weights yet
        let hasWeights = false;
        for (let r = 0; r < gridRows; r++) {
            for (let c = 0; c < gridCols; c++) {
                if (gridState[r][c] > 1) hasWeights = true;
            }
        }
        if (!hasWeights) {
            const terrainTypes = [2, 3, 4, 5];
            const numBlobs = Math.floor((gridRows * gridCols) / 12);
            for (let i = 0; i < numBlobs; i++) {
                let tr = Math.floor(Math.random() * (gridRows - 2)) + 1;
                let tc = Math.floor(Math.random() * (gridCols - 2)) + 1;
                if (gridState[tr][tc] === 1) { 
                    let t = terrainTypes[Math.floor(Math.random() * terrainTypes.length)];
                    for(let dr = -1; dr <= 1; dr++) {
                        for(let dc = -1; dc <= 1; dc++) {
                            let nr = tr + dr, nc = tc + dc;
                            if (nr > 0 && nr < gridRows-1 && nc > 0 && nc < gridCols-1) {
                                if (gridState[nr][nc] === 1 && Math.random() < 0.6) {
                                    gridState[nr][nc] = t;
                                }
                            }
                        }
                    }
                }
            }
        }
    } else {
        terrainBar.classList.add('hidden');
        if (currentTool.startsWith('weight-')) {
            document.querySelector('.btn-tool[data-tool="wall"]').click();
        }
    }
    
    // Always re-render to either show or hide the weights immediately
    renderGrid();
});

const terrainWeights = {
    1: 1, 2: 2, 3: 4, 4: 7, 5: 10
};

[2,3,4,5].forEach(id => {
    document.getElementById(`weight-val-${id}`)?.addEventListener('change', (e) => {
        let val = parseInt(e.target.value);
        if (isNaN(val) || val < 1) {
            val = 1;
            e.target.value = 1;
        }
        terrainWeights[id] = val;
    });
});

let isDrawing   = false;
let isRunning   = false;
let executionStopped = false;
let executionStartTime = 0;
let timerInterval = null;
let coordsVisible = false;
let coordOrigin = localStorage.getItem('algocode-origin') || 'bottom-left'; // 'bottom-left' | 'top-left'
let currentLanguage = localStorage.getItem('algocode-lang') || 'python';

function toCoord(r, c) {
    if (coordOrigin === 'bottom-left') {
        return [c, gridRows - 1 - r]; // [x, y]
    }
    return [r, c]; // [row, col]
}

function fromCoord(a, b) {
    if (coordOrigin === 'bottom-left') {
        return [gridRows - 1 - b, a]; // [r, c] from [x, y]
    }
    return [a, b]; // [r, c] from [row, col]
}

// ─── File Management State ───
let openFiles = [];
let activeFileId = null;
let fileIdCounter = 0;

// DOM references
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ═══════════════════════════════════════════════════════
//  Initialization
// ═══════════════════════════════════════════════════════

async function init() {
    setLoaderStatus('Setting up editor…', 15);
    initEditor();

    setLoaderStatus('Initializing grid…', 30);
    if (coordOrigin === 'bottom-left') {
        startNode = [gridRows - 2, 1];
        goalNode  = [1, gridCols - 2];
    } else {
        startNode = [1, 1];
        goalNode  = [gridRows - 2, gridCols - 2];
    }
    initGrid();
    updateOriginButtonUI();
    renderGrid();
    initContinuousSpace();
    setArenaMode(arenaMode, false);

    setLoaderStatus('Loading Python runtime… (this may take a moment)', 40);
    await initPyodide();

    setLoaderStatus('Ready!', 100);

    // Initialize first file tab
    createNewFile(true);
    
    initEventListeners();

    showApp();
}

function setLoaderStatus(text, progress) {
    const statusEl = $('#loader-status');
    const progressEl = $('#loader-progress');
    if (statusEl) statusEl.textContent = text;
    if (progressEl) progressEl.style.width = progress + '%';
}

function showApp() {
    setTimeout(() => {
        const loader = $('#app-loader');
        loader.classList.add('fade-out');
        $('#app').classList.remove('hidden');
        setTimeout(() => loader.style.display = 'none', 500);
        // Resize editor after visible
        setTimeout(() => {
            editor.resize();
            renderGrid();
            resizeContinuousCanvas();
        }, 100);
    }, 300);
}

// ═══════════════════════════════════════════════════════
//  Ace Editor
// ═══════════════════════════════════════════════════════

function initEditor() {
    editor = ace.edit('editor');
    editor.setTheme('ace/theme/monokai');
    editor.session.setMode('ace/mode/python');
    editor.setOptions({
        fontSize: '13.5px',
        fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
        showPrintMargin: false,
        highlightActiveLine: true,
        highlightSelectedWord: true,
        showGutter: true,
        tabSize: 4,
        useSoftTabs: true,
        wrap: false,
        scrollPastEnd: 0.3,
        displayIndentGuides: true,
        animatedScroll: true,
    });
    
    // Listen for changes to mark file as dirty
    let autoSaveTimer = null;
    editor.session.on('change', () => {
        // Auto-save debounce
        if (activeFileId && !isSwitchingFile) {
            const activeFile = openFiles.find(f => f.id === activeFileId);
            if (activeFile && activeFile.fileHandle) {
                clearTimeout(autoSaveTimer);
                autoSaveTimer = setTimeout(() => {
                    if (activeFile.isDirty) {
                        saveCurrentFile(false);
                        activeFile.isDirty = false;
                        renderTabs();
                    }
                }, 1000);
            }
        }

        if (!activeFileId || isSwitchingFile) return;
        const activeFile = openFiles.find(f => f.id === activeFileId);
        if (activeFile && !activeFile.isDirty) {
            // Check if it actually changed from saved content (simplified: just mark dirty)
            activeFile.isDirty = true;
            renderTabs();
        }
    });

    // Ctrl+Enter / Cmd+Enter to run
    editor.commands.addCommand({
        name: 'runCode',
        bindKey: { win: 'Ctrl-Enter', mac: 'Cmd-Enter' },
        exec: () => onRun(),
    });

    // Ctrl+S / Cmd+S to save
    editor.commands.addCommand({
        name: 'saveFile',
        bindKey: { win: 'Ctrl-S', mac: 'Cmd-S' },
        exec: () => saveCurrentFile(false),
    });

    // Ctrl+Shift+S / Cmd+Shift+S for Save As
    editor.commands.addCommand({
        name: 'saveAsFile',
        bindKey: { win: 'Ctrl-Shift-S', mac: 'Cmd-Shift-S' },
        exec: () => saveCurrentFile(true),
    });
}

// ═══════════════════════════════════════════════════════
//  File Management & Tabs
// ═══════════════════════════════════════════════════════

let isSwitchingFile = false;

async function createNewFile(autoCreate = false) {
    if (isRunning) return;

    let filename = '';
    let lang = 'python';
    let fileHandle = null;

    if (autoCreate === true) {
        fileIdCounter++;
        filename = `algorithm_${fileIdCounter}.py`;
        lang = 'python';
    } else {
        try {
            if ('showSaveFilePicker' in window) {
                fileHandle = await window.showSaveFilePicker({
                    suggestedName: `algorithm_${fileIdCounter + 1}.py`,
                    types: [
                        { description: 'Python File', accept: {'text/x-python': ['.py']} },
                        { description: 'C++ File', accept: {'text/x-c++src': ['.cpp', '.cc', '.cxx', '.c']} }
                    ]
                });
                const fileData = await fileHandle.getFile();
                filename = fileData.name;
            } else {
                filename = prompt("Enter new file name (must end in .py or .cpp):", `algorithm_${fileIdCounter + 1}.py`);
                if (!filename) return;
            }
        } catch (err) {
            if (err.name !== 'AbortError') {
                appendToConsole(`❌ Error creating file: ${err.message}`, 'error');
            }
            return;
        }

        const lowerName = filename.toLowerCase();
        if (lowerName.endsWith('.cpp') || lowerName.endsWith('.cc') || lowerName.endsWith('.cxx') || lowerName.endsWith('.c')) {
            lang = 'cpp';
        } else if (lowerName.endsWith('.py')) {
            lang = 'python';
        } else {
            alert("Invalid file extension. Please use .py or .cpp");
            return;
        }
        fileIdCounter++;
    }

    const id = 'file_' + fileIdCounter;
    
    const newFile = {
        id: id,
        name: filename,
        content: lang === 'python' ? getPythonTemplate() : getCppTemplate(),
        language: lang,
        isDirty: false,
        fileHandle: fileHandle
    };

    if (fileHandle) {
        try {
            const writable = await fileHandle.createWritable();
            await writable.write(newFile.content);
            await writable.close();
            appendToConsole(`Created ${filename}`, 'info');
        } catch(e) {
            appendToConsole(`❌ Error saving file: ${e.message}`, 'error');
        }
    }
    
    openFiles.push(newFile);
    switchToFile(id);
}

function switchToFile(id) {
    if (isRunning) return;

    // Save current editor content to the active file before switching
    if (activeFileId) {
        const currentFile = openFiles.find(f => f.id === activeFileId);
        if (currentFile) {
            currentFile.content = editor.getValue();
        }
    }

    const file = openFiles.find(f => f.id === id);
    if (!file) return;

    activeFileId = id;
    currentLanguage = file.language;
    
    // Update editor
    isSwitchingFile = true;
    editor.session.setMode(file.language === 'python' ? 'ace/mode/python' : 'ace/mode/c_cpp');
    editor.setValue(file.content, -1);
    editor.getSession().clearAnnotations();
    isSwitchingFile = false;
    
    editor.focus();

    renderTabs();
    setStatusReady();
}

function closeFile(id, force = false) {
    if (isRunning) return;
    
    const fileIndex = openFiles.findIndex(f => f.id === id);
    if (fileIndex === -1) return;
    const file = openFiles[fileIndex];

    if (file.isDirty && !force) {
        if (!confirm(`Save changes to ${file.name} before closing?`)) {
            // For a real IDE, you'd prompt "Save, Don't Save, Cancel". 
            // We simplify here: if they cancel the confirm, we don't close.
            return;
        }
    }

    openFiles.splice(fileIndex, 1);

    if (openFiles.length === 0) {
        createNewFile(); // Always keep at least one file open
    } else if (activeFileId === id) {
        // Switch to the previous tab, or the next if it was the first
        const nextIndex = Math.max(0, fileIndex - 1);
        switchToFile(openFiles[nextIndex].id);
    } else {
        renderTabs();
    }
}

function renderTabs() {
    const container = $('#tabs-container');
    container.innerHTML = '';

    openFiles.forEach(file => {
        const tab = document.createElement('div');
        tab.className = `editor-tab ${file.id === activeFileId ? 'active' : ''} ${file.isDirty ? 'dirty' : ''}`;
        tab.onclick = () => switchToFile(file.id);

        // Name span
        const nameSpan = document.createElement('span');
        nameSpan.className = 'tab-name';
        nameSpan.textContent = file.name;
        
        // Double click to rename (if it's not a local disk file)
        nameSpan.ondblclick = (e) => {
            e.stopPropagation();
            if (file.fileHandle) {
                alert("Cannot rename files opened from disk directly. Use Save As.");
                return;
            }
            
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'tab-rename-input';
            input.value = file.name;
            
            const finishRename = () => {
                const newName = input.value.trim();
                if (newName && newName !== file.name) {
                    file.name = newName;
                    file.fileHandle = null; // Name changed, force Save As
                    // Auto-update extension and language mode if they typed .py or .cpp
                    const lowerName = newName.toLowerCase();
                    if (lowerName.endsWith('.py')) {
                        file.language = 'python';
                        if (file.id === activeFileId) {
                            currentLanguage = 'python';
                            editor.session.setMode('ace/mode/python');
                        }
                    } else if (lowerName.endsWith('.cpp') || lowerName.endsWith('.cc') || lowerName.endsWith('.cxx') || lowerName.endsWith('.c')) {
                        file.language = 'cpp';
                        if (file.id === activeFileId) {
                            currentLanguage = 'cpp';
                            editor.session.setMode('ace/mode/c_cpp');
                        }
                    }
                }
                renderTabs();
            };
            
            input.onblur = finishRename;
            input.onkeydown = (e) => {
                if (e.key === 'Enter') finishRename();
                if (e.key === 'Escape') renderTabs();
            };
            
            tab.replaceChild(input, nameSpan);
            input.focus();
            input.select();
        };

        // Dirty dot
        const dot = document.createElement('div');
        dot.className = 'tab-dirty-dot';

        // Close button
        const closeBtn = document.createElement('div');
        closeBtn.className = 'tab-close';
        closeBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
        closeBtn.onclick = (e) => {
            e.stopPropagation();
            closeFile(file.id);
        };

        tab.appendChild(nameSpan);
        tab.appendChild(dot);
        tab.appendChild(closeBtn);
        container.appendChild(tab);
    });
}


// ═══════════════════════════════════════════════════════
//  Local Disk Integration (File System Access API)
// ═══════════════════════════════════════════════════════

async function openLocalFile() {
    if (isRunning) return;

    try {
        if ('showOpenFilePicker' in window) {
            // Modern API
            const fileHandles = await window.showOpenFilePicker({
                multiple: true,
                types: [
                    {
                        description: 'Code Files',
                        accept: {
                            'text/x-python': ['.py'],
                            'text/x-c++src': ['.cpp', '.cc', '.cxx']
                        }
                    }
                ]
            });
            
            for (const fileHandle of fileHandles) {
                const fileData = await fileHandle.getFile();
                const contents = await fileData.text();
                
                // Determine language from extension
                const lowerName = fileData.name.toLowerCase();
                const lang = lowerName.endsWith('.cpp') || lowerName.endsWith('.cc') || lowerName.endsWith('.cxx') || lowerName.endsWith('.c') ? 'cpp' : 'python';
                
                fileIdCounter++;
                const id = 'file_' + fileIdCounter;
                openFiles.push({
                    id: id,
                    name: fileData.name,
                    content: contents,
                    language: lang,
                    isDirty: false,
                    fileHandle: fileHandle
                });
                
                switchToFile(id);
                appendToConsole(`Opened ${fileData.name}`, 'info');
            }

        } else {
            // Fallback for older browsers (standard file input)
            const input = document.createElement('input');
            input.type = 'file';
            input.multiple = true;
            input.accept = '.py,.cpp,.cc';
            input.onchange = e => {
                const files = e.target.files;
                if (!files || files.length === 0) return;
                
                for (let i = 0; i < files.length; i++) {
                    const fileData = files[i];
                    const reader = new FileReader();
                    reader.onload = ev => {
                        const contents = ev.target.result;
                        const lowerName = fileData.name.toLowerCase();
                        const lang = lowerName.endsWith('.cpp') || lowerName.endsWith('.cc') || lowerName.endsWith('.cxx') || lowerName.endsWith('.c') ? 'cpp' : 'python';
                        
                        fileIdCounter++;
                        const id = 'file_' + fileIdCounter;
                        openFiles.push({
                            id: id,
                            name: fileData.name,
                            content: contents,
                            language: lang,
                            isDirty: false,
                            fileHandle: null // Cannot hold handle with standard input
                        });
                        
                        switchToFile(id);
                        appendToConsole(`Opened ${fileData.name}`, 'info');
                    };
                    reader.readAsText(fileData);
                }
            };
            input.click();
        }
    } catch (err) {
        // User cancelled or error
        if (err.name !== 'AbortError') {
            appendToConsole(`❌ Error opening file: ${err.message}`, 'error');
        }
    }
}

async function saveCurrentFile(forceSaveAs = false) {
    if (isRunning || !activeFileId) return;
    
    const file = openFiles.find(f => f.id === activeFileId);
    if (!file) return;

    // Update content from editor
    file.content = editor.getValue();

    try {
        if ('showSaveFilePicker' in window) {
            // Modern API
            if (forceSaveAs || !file.fileHandle) {
                // Pick a new file location
                const ext = file.language === 'python' ? '.py' : '.cpp';
                file.fileHandle = await window.showSaveFilePicker({
                    suggestedName: file.name,
                    types: [{
                        description: file.language === 'python' ? 'Python File' : 'C++ File',
                        accept: file.language === 'python' ? {'text/x-python': ['.py']} : {'text/x-c++src': ['.cpp', '.cc', '.cxx', '.c']}
                    }]
                });
                // Update name based on user's choice
                const fileData = await file.fileHandle.getFile();
                file.name = fileData.name;
            }
            
            // Write to disk
            const writable = await file.fileHandle.createWritable();
            await writable.write(file.content);
            await writable.close();
            
            file.isDirty = false;
            renderTabs();
            appendToConsole(`Saved ${file.name} to disk.`, 'success');
            
        } else {
            // Fallback: Download file
            const blob = new Blob([file.content], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = file.name;
            a.click();
            URL.revokeObjectURL(url);
            
            file.isDirty = false;
            renderTabs();
            appendToConsole(`Downloaded ${file.name}.`, 'success');
        }
    } catch (err) {
        if (err.name !== 'AbortError') {
            appendToConsole(`❌ Error saving file: ${err.message}`, 'error');
        }
    }
}

function getPythonTemplate() {
    return `# ═══════════════════════════════════════════════════════════
#  AlgoCode — Continuous Space & Vehicle Guide
# ═══════════════════════════════════════════════════════════
#
#  SPACE & OBSTACLES:
#    W, H  = visualizer.get_bounds()       # World size in meters (e.g. 100.0, 100.0)
#    start = visualizer.get_start()        # (x, y) float tuple
#    goal  = visualizer.get_goal()         # (x, y) float tuple
#    visualizer.is_collision(x, y, margin) # True if point hits bounds/obstacle
#    visualizer.is_line_free(x1,y1, x2,y2, margin) # True if segment is clear
#
#  PLANNER VISUALIZATION:
#    visualizer.visit((x, y))              # Blue dot (visited)
#    visualizer.open((x, y))               # Amber dot (frontier)
#    visualizer.close((x, y))              # Purple dot (explored)
#    visualizer.draw_edge(p1, p2)          # Draw search tree edge
#    visualizer.path([(x, y), ...])        # Draw planned waypoints
#
#  VEHICLE & TELEMETRY (replaces matplotlib plt.plot / plt.pause):
#    visualizer.update_vehicle(
#        x, y, theta,                      # Position (m) & heading (rad)
#        steer=delta, v=V, acc=acc_now,    # Steering (rad), speed (m/s), accel (m/s^2)
#        lookahead=(lx, ly),               # Green lookahead point (optional)
#        status="Running", sim_time=t, max_speed=20.0
#    )
#    await visualizer.sleep(16)            # Yield to animate (~60 FPS)
#
#  HOW TO CONNECT YOUR CODES:
#    1. Put your path planner inside:   async def plan_path(start, goal) -> [(x,y), ...]
#    2. Put friend's model inside:      async def run_vehicle(path)
#       (Replace his matplotlib ax.clear()/ax.arrow()/plt.pause() with
#        visualizer.update_vehicle(...) + await visualizer.sleep(16))
#    3. Connect them:
#         path = await plan_path(visualizer.get_start(), visualizer.get_goal())
#         if path:
#             visualizer.path(path)
#             await run_vehicle(path)
# ═══════════════════════════════════════════════════════════

`;
}

function getCppTemplate() {
    return `// ═══════════════════════════════════════════════════════════
//  AlgoCode — Write Your Algorithm Here (C++)
// ═══════════════════════════════════════════════════════════
//
//  GRID INFO:
//    get_grid_cell(row, col)   → returns 0 (empty) or 1 (wall)
//    int start_r, start_c;
//    get_start(start_r, start_c);
//    int goal_r, goal_c;
//    get_goal(goal_r, goal_c);
//    int rows, cols;
//    get_grid_size(rows, cols);
//
//  VISUALIZATION:
//    visit(row, col);          // Mark as visited (blue)
//    open_node(row, col);      // Mark as frontier (amber)
//    close_node(row, col);     // Mark as explored (purple)
//    mark_path(row, col);      // Mark as path (gold)
//    viz_sleep(ms);            // Pause for animation
//    move_robot_to(row, col);  // Move robot to cell
//
//  cout << "text" << endl;  → output appears in the console below
//
//  NOTE: Animation is batched — your code runs first, then
//        visualization commands are replayed with animation.
// ═══════════════════════════════════════════════════════════
#include <iostream>
using namespace std;

int main() {
    // Get grid info
    int start_r, start_c, goal_r, goal_c, rows, cols;
    get_start(start_r, start_c);
    get_goal(goal_r, goal_c);
    get_grid_size(rows, cols);

    cout << "Grid: " << rows << " x " << cols << endl;
    cout << "Start: (" << start_r << ", " << start_c << ")" << endl;
    cout << "Goal: (" << goal_r << ", " << goal_c << ")" << endl;

    // Example: check if a cell is a wall
    // if (get_grid_cell(r, c) == 0) { /* empty */ }

    // Write your algorithm here!

    return 0;
}
`;
}

// ═══════════════════════════════════════════════════════
//  Grid Management
// ═══════════════════════════════════════════════════════

function initGrid() {
    gridState = [];
    for (let r = 0; r < gridRows; r++) {
        gridState[r] = new Array(gridCols).fill(1); // 1 = Normal/Empty
    }
}

function renderGrid() {
    const grid = $('#grid');
    const container = $('#grid-container');

    const wrapper = $('#grid-wrapper');
    if (wrapper) {
        wrapper.classList.toggle('origin-bottom-left', coordOrigin === 'bottom-left');
        wrapper.classList.toggle('origin-top-left', coordOrigin !== 'bottom-left');
    }

    // Reserve space for labels when visible
    const labelSpace = coordsVisible ? 22 : 0;
    const maxW = container.clientWidth - 32 - labelSpace;
    const maxH = container.clientHeight - 32 - labelSpace;
    const cellSize = Math.max(Math.floor(Math.min(maxW / gridCols, maxH / gridRows)), 8);

    grid.style.gridTemplateColumns = `repeat(${gridCols}, ${cellSize}px)`;
    grid.style.gridTemplateRows    = `repeat(${gridRows}, ${cellSize}px)`;

    grid.innerHTML = '';
    cellElements = [];

    for (let r = 0; r < gridRows; r++) {
        cellElements[r] = [];
        for (let c = 0; c < gridCols; c++) {
            const cell = document.createElement('div');
            cell.className = 'cell';
            cell.dataset.row = r;
            cell.dataset.col = c;

            const coord = toCoord(r, c);
            if (coordOrigin === 'bottom-left') {
                cell.title = `(${coord[0]}, ${coord[1]}) [x: ${coord[0]}, y: ${coord[1]}]`;
            } else {
                cell.title = `(${coord[0]}, ${coord[1]}) [row: ${coord[0]}, col: ${coord[1]}]`;
            }

            if (r === startNode[0] && c === startNode[1]) {
                cell.classList.add('start');
            } else if (r === goalNode[0] && c === goalNode[1]) {
                cell.classList.add('goal');
            } else if (gridState[r][c] === -1) {
                cell.classList.add('wall');
            } else if (isWeightsEnabled && gridState[r][c] > 1) {
                cell.classList.add('weight-' + gridState[r][c]);
            }

            grid.appendChild(cell);
            cellElements[r][c] = cell;
        }
    }

    // Render axis labels
    renderAxisLabels(cellSize);
}

function renderAxisLabels(cellSize) {
    const colLabels = $('#col-labels');
    const rowLabels = $('#row-labels');

    // Column labels (X axis)
    colLabels.innerHTML = '';
    // Add spacer to align with row-labels width
    if (coordsVisible) {
        const spacer = document.createElement('span');
        spacer.style.width = '22px';
        spacer.style.flexShrink = '0';
        colLabels.appendChild(spacer);
    }
    for (let c = 0; c < gridCols; c++) {
        const label = document.createElement('span');
        label.className = 'axis-label';
        label.textContent = c;
        // +1 accounts for the 1px gap between cells
        label.style.width = (cellSize + 1) + 'px';
        colLabels.appendChild(label);
    }

    // Row labels (Y axis — along the left)
    rowLabels.innerHTML = '';
    for (let r = 0; r < gridRows; r++) {
        const label = document.createElement('span');
        label.className = 'axis-label';
        const val = (coordOrigin === 'bottom-left') ? (gridRows - 1 - r) : r;
        label.textContent = val;
        label.style.height = (cellSize + 1) + 'px';
        rowLabels.appendChild(label);
    }

    // Show/hide based on state
    colLabels.classList.toggle('hidden', !coordsVisible);
    rowLabels.classList.toggle('hidden', !coordsVisible);
}

function updateCellVisual(r, c) {
    const cell = cellElements[r]?.[c];
    if (!cell) return;

    // Remove all state classes
    cell.classList.remove('wall', 'start', 'goal', 'visited', 'open', 'closed', 'path', 'weight-2', 'weight-3', 'weight-4', 'weight-5');

    if (r === startNode[0] && c === startNode[1]) {
        cell.classList.add('start');
    } else if (r === goalNode[0] && c === goalNode[1]) {
        cell.classList.add('goal');
    } else if (gridState[r][c] === -1) {
        cell.classList.add('wall');
    } else if (isWeightsEnabled && gridState[r][c] > 1) {
        cell.classList.add('weight-' + gridState[r][c]);
    }
}

function clearVisualization() {
    for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
            const cell = cellElements[r]?.[c];
            if (cell) {
                cell.classList.remove('visited', 'open', 'closed', 'path');
            }
        }
    }
    hideRobot();

    // Clear continuous visualization overlays
    cVisited = [];
    cOpen = [];
    cClosed = [];
    cEdges = [];
    cRefPath = [];
    cExtraPoints = [];
    cExtraLines = [];
    cTrajectory = [];
    cVehicle = null;
    cTravelledDist = 0;
    resetTelemetryPanel();
    scheduleContinuousRender();
}

function clearGrid() {
    for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
            gridState[r][c] = 1; // 1 = Normal/Empty
        }
    }
    if (coordOrigin === 'bottom-left') {
        startNode = [gridRows - 2, 1];
        goalNode  = [1, gridCols - 2];
    } else {
        startNode = [1, 1];
        goalNode  = [gridRows - 2, gridCols - 2];
    }
    renderGrid();
}

function changeGridSize(size) {
    gridRows = size;
    gridCols = size;
    if (coordOrigin === 'bottom-left') {
        startNode = [size - 2, 1];
        goalNode  = [1, size - 2];
    } else {
        startNode = [1, 1];
        goalNode  = [size - 2, size - 2];
    }
    initGrid();
    renderGrid();
}

// ═══════════════════════════════════════════════════════
//  Maze Generation (Iterative Recursive Backtracking)
// ═══════════════════════════════════════════════════════

function generateMaze() {
    // Fill with walls (-1)
    for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
            gridState[r][c] = -1;
        }
    }

    // Iterative DFS to carve passages (1 for empty)
    const stack = [[1, 1]];
    gridState[1][1] = 1;

    while (stack.length > 0) {
        const [r, c] = stack[stack.length - 1];
        const neighbors = [];

        for (const [dr, dc] of [[-2,0],[2,0],[0,-2],[0,2]]) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr > 0 && nr < gridRows - 1 && nc > 0 && nc < gridCols - 1 && gridState[nr][nc] === -1) {
                neighbors.push([nr, nc, dr, dc]);
            }
        }

        if (neighbors.length > 0) {
            const idx = Math.floor(Math.random() * neighbors.length);
            const [nr, nc, dr, dc] = neighbors[idx];
            gridState[r + dr / 2][c + dc / 2] = 1;
            gridState[nr][nc] = 1;
            stack.push([nr, nc]);
        } else {
            stack.pop();
        }
    }
    
    // Add multiple paths by breaking a few random walls (to make it a graph instead of a tree)
    let breakChance = isWeightsEnabled ? 0.08 : 0.03; // Slightly more open if weights are used
    for (let r = 1; r < gridRows - 1; r++) {
        for (let c = 1; c < gridCols - 1; c++) {
            if (gridState[r][c] === -1 && Math.random() < breakChance) {
                gridState[r][c] = 1;
            }
        }
    }

    if (coordOrigin === 'bottom-left') {
        startNode = [gridRows - 2, 1];
        goalNode  = [1, gridCols - 2];
    } else {
        startNode = [1, 1];
        goalNode  = [gridRows - 2, gridCols - 2];
    }
    gridState[startNode[0]][startNode[1]] = 1;
    gridState[goalNode[0]][goalNode[1]] = 1;

    if (gridRows % 2 === 0) {
        if (goalNode[0] > 1) gridState[goalNode[0]-1][goalNode[1]] = 1;
    }
    if (gridCols % 2 === 0) {
        if (goalNode[1] > 1) gridState[goalNode[0]][goalNode[1]-1] = 1;
    }

    clearVisualization();
    renderGrid();
}

// ═══════════════════════════════════════════════════════
//  Grid Interaction (Drawing Tools)
// ═══════════════════════════════════════════════════════

function handleCellInteraction(r, c) {
    if (isRunning) return;

    if (currentTool === 'wall') {
        if (!isStartOrGoal(r, c)) {
            gridState[r][c] = -1;
            updateCellVisual(r, c);
        }
    } else if (currentTool === 'erase') {
        if (!isStartOrGoal(r, c)) {
            gridState[r][c] = 1;
            updateCellVisual(r, c);
        }
    } else if (currentTool.startsWith('weight-')) {
        const typeId = parseInt(currentTool.split('-')[1]);
        if (!isStartOrGoal(r, c)) {
            gridState[r][c] = typeId;
            updateCellVisual(r, c);
        }
    } else if (currentTool === 'start') {
        moveStartNode(r, c);
    } else if (currentTool === 'goal') {
        moveGoalNode(r, c);
    }
}

function isStartOrGoal(r, c) {
    return (r === startNode[0] && c === startNode[1]) ||
           (r === goalNode[0]  && c === goalNode[1]);
}

function moveStartNode(r, c) {
    if (r === goalNode[0] && c === goalNode[1]) return;
    const oldR = startNode[0], oldC = startNode[1];
    startNode = [r, c];
    gridState[r][c] = 1; // Clear wall if any
    updateCellVisual(oldR, oldC);
    updateCellVisual(r, c);
}

function moveGoalNode(r, c) {
    if (r === startNode[0] && c === startNode[1]) return;
    const oldR = goalNode[0], oldC = goalNode[1];
    goalNode = [r, c];
    gridState[r][c] = 1;
    updateCellVisual(oldR, oldC);
    updateCellVisual(r, c);
}

function getCellFromEvent(e) {
    const cell = e.target.closest('.cell');
    if (!cell) return null;
    return [parseInt(cell.dataset.row), parseInt(cell.dataset.col)];
}

// ═══════════════════════════════════════════════════════
//  Robot
// ═══════════════════════════════════════════════════════

function showRobotAt(row, col) {
    const cell = cellElements[row]?.[col];
    if (!cell) return;

    const robot = $('#robot');
    const innerEl = $('#grid-inner');
    const innerRect = innerEl.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();

    robot.classList.remove('hidden');
    robot.style.left = (cellRect.left - innerRect.left + cellRect.width / 2 - 10) + 'px';
    robot.style.top  = (cellRect.top  - innerRect.top  + cellRect.height / 2 - 10) + 'px';
}

function hideRobot() {
    $('#robot').classList.add('hidden');
}

// ═══════════════════════════════════════════════════════
//  Continuous 2D Space Engine & Telemetry
// ═══════════════════════════════════════════════════════

function initContinuousSpace() {
    cObstacles = [];
    resetTelemetryPanel();
    resizeContinuousCanvas();

    const container = $('#continuous-container');
    if (container && typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => resizeContinuousCanvas());
        ro.observe(container);
    }
}

function setArenaMode(mode, logToConsole = true) {
    arenaMode = mode;
    localStorage.setItem('algocode-mode', mode);

    $$('#mode-switch .mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
    });

    const isCont = mode === 'continuous';
    $('#continuous-header-controls')?.classList.toggle('hidden', !isCont);
    $('#continuous-toolbar')?.classList.toggle('hidden', !isCont);
    $('#continuous-container')?.classList.toggle('hidden', !isCont);
    $('#telemetry-panel')?.classList.toggle('hidden', !isCont);

    $('#grid-header-controls')?.classList.toggle('hidden', isCont);
    $('#grid-toolbar')?.classList.toggle('hidden', isCont);
    $('#grid-container')?.classList.toggle('hidden', isCont);
    if (isCont) {
        $('#terrain-toolbar')?.classList.add('hidden');
        resizeContinuousCanvas();
    } else {
        if (isWeightsEnabled) $('#terrain-toolbar')?.classList.remove('hidden');
        renderGrid();
    }

    if (logToConsole) {
        appendToConsole(`Switched to ${isCont ? 'Continuous 2D Space' : 'Discrete Grid'} mode.`, 'info');
    }
}

function resizeContinuousCanvas() {
    const container = $('#continuous-container');
    const canvas = $('#continuous-canvas');
    if (!container || !canvas || container.classList.contains('hidden')) return;

    const pad = 28;
    const availW = Math.max(200, container.clientWidth - pad);
    const availH = Math.max(200, container.clientHeight - pad);
    const size = Math.floor(Math.min(availW, availH));
    const dpr = window.devicePixelRatio || 1;

    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    canvas.width = Math.floor(size * dpr);
    canvas.height = Math.floor(size * dpr);
    renderContinuousCanvas();
}

function worldToCanvas(wx, wy, canvasSize) {
    const pad = 26;
    const drawSize = canvasSize - pad * 2;
    const cx = pad + (wx / worldWidth) * drawSize;
    const cy = pad + (1 - wy / worldHeight) * drawSize;
    return [cx, cy];
}

function canvasToWorld(cx, cy, cssSize) {
    const pad = 26;
    const drawSize = cssSize - pad * 2;
    const wx = ((cx - pad) / drawSize) * worldWidth;
    const wy = (1 - (cy - pad) / drawSize) * worldHeight;
    return [
        Math.max(0, Math.min(worldWidth, wx)),
        Math.max(0, Math.min(worldHeight, wy))
    ];
}

function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInObstacle(x, y, margin = 0) {
    if (x < margin || x > worldWidth - margin || y < margin || y > worldHeight - margin) {
        return true;
    }
    for (let i = 0; i < cObstacles.length; i++) {
        const ob = cObstacles[i];
        if (ob.type === 'circle') {
            if (Math.hypot(x - ob.x, y - ob.y) <= ob.r + margin) return true;
        } else if (ob.type === 'rect') {
            if (x >= ob.x - margin && x <= ob.x + ob.w + margin &&
                y >= ob.y - margin && y <= ob.y + ob.h + margin) {
                return true;
            }
        } else if (ob.type === 'stroke') {
            const pts = ob.points;
            const r = ob.radius + margin;
            for (let j = 0; j < pts.length; j++) {
                if (j === 0 && pts.length === 1) {
                    if (Math.hypot(x - pts[0].x, y - pts[0].y) <= r) return true;
                } else if (j > 0) {
                    if (distToSegment(x, y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= r) {
                        return true;
                    }
                }
            }
        }
    }
    return false;
}

function segmentIntersectsObstacle(x1, y1, x2, y2, margin = 0) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const step = Math.max(0.8, worldWidth * 0.012);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = x1 + (x2 - x1) * t;
        const py = y1 + (y2 - y1) * t;
        if (pointInObstacle(px, py, margin)) return true;
    }
    return false;
}

function generateRandomContinuousObstacles(shouldRender = true) {
    cObstacles = [];
    const scale = worldWidth / 100;
    const count = 8;
    let attempts = 0;
    while (cObstacles.length < count && attempts < 100) {
        attempts++;
        if (Math.random() < 0.5) {
            const r = (4 + Math.random() * 6) * scale;
            const x = r + 8 * scale + Math.random() * (worldWidth - 2 * (r + 8 * scale));
            const y = r + 8 * scale + Math.random() * (worldHeight - 2 * (r + 8 * scale));
            if (Math.hypot(x - cStart.x, y - cStart.y) < r + 8 * scale) continue;
            if (Math.hypot(x - cGoal.x, y - cGoal.y) < r + 8 * scale) continue;
            cObstacles.push({ type: 'circle', x, y, r });
        } else {
            const w = (7 + Math.random() * 14) * scale;
            const h = (7 + Math.random() * 14) * scale;
            const x = 6 * scale + Math.random() * (worldWidth - w - 12 * scale);
            const y = 6 * scale + Math.random() * (worldHeight - h - 12 * scale);
            const cx = x + w / 2, cy = y + h / 2;
            const rad = Math.hypot(w / 2, h / 2);
            if (Math.hypot(cx - cStart.x, cy - cStart.y) < rad + 6 * scale) continue;
            if (Math.hypot(cx - cGoal.x, cy - cGoal.y) < rad + 6 * scale) continue;
            cObstacles.push({ type: 'rect', x, y, w, h });
        }
    }
    updateTelemetryCounts();
    if (shouldRender) scheduleContinuousRender();
}

function clearContinuousObstacles() {
    cObstacles = [];
    clearVisualization();
    updateTelemetryCounts();
    scheduleContinuousRender();
}

function eraseObstacleAt(wx, wy) {
    const hitTol = worldWidth * 0.025;
    const before = cObstacles.length;
    cObstacles = cObstacles.filter(ob => {
        if (ob.type === 'circle') {
            return Math.hypot(wx - ob.x, wy - ob.y) > ob.r + hitTol;
        } else if (ob.type === 'rect') {
            return !(wx >= ob.x - hitTol && wx <= ob.x + ob.w + hitTol &&
                     wy >= ob.y - hitTol && wy <= ob.y + ob.h + hitTol);
        } else if (ob.type === 'stroke') {
            for (let j = 0; j < ob.points.length; j++) {
                if (j === 0 && ob.points.length === 1) {
                    if (Math.hypot(wx - ob.points[0].x, wy - ob.points[0].y) <= ob.radius + hitTol) return false;
                } else if (j > 0) {
                    if (distToSegment(wx, wy, ob.points[j - 1].x, ob.points[j - 1].y, ob.points[j].x, ob.points[j].y) <= ob.radius + hitTol) {
                        return false;
                    }
                }
            }
            return true;
        }
        return true;
    });
    if (cObstacles.length !== before) {
        updateTelemetryCounts();
        scheduleContinuousRender();
    }
}

function scheduleContinuousRender() {
    if (cRenderScheduled) return;
    cRenderScheduled = true;
    requestAnimationFrame(() => {
        cRenderScheduled = false;
        renderContinuousCanvas();
    });
}

function renderContinuousCanvas() {
    const canvas = $('#continuous-canvas');
    if (!canvas || canvas.width === 0) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const size = canvas.width / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, size, size);

    const pad = 26;
    const drawSize = size - pad * 2;
    const pxPerMeter = drawSize / worldWidth;

    // Arena boundary
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(pad, pad, drawSize, drawSize);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pad, pad, drawSize, drawSize);

    // Reference gridlines & axis labels
    const step = worldWidth <= 50 ? 10 : (worldWidth <= 100 ? 20 : 25);
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#64748b';
    for (let v = 0; v <= worldWidth; v += step) {
        const [gx] = worldToCanvas(v, 0, size);
        const [, gy] = worldToCanvas(0, v, size);

        if (cShowGridlines && v > 0 && v < worldWidth) {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(gx, pad);
            ctx.lineTo(gx, pad + drawSize);
            ctx.moveTo(pad, gy);
            ctx.lineTo(pad + drawSize, gy);
            ctx.stroke();
        }

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(v), gx, pad + drawSize + 5);

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(v), pad - 6, gy);
    }

    // Clip to arena for interior drawing
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad, pad, drawSize, drawSize);
    ctx.clip();

    // Obstacles
    ctx.fillStyle = '#334155';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.5;
    for (const ob of cObstacles) {
        if (ob.type === 'circle') {
            const [cx, cy] = worldToCanvas(ob.x, ob.y, size);
            ctx.beginPath();
            ctx.arc(cx, cy, ob.r * pxPerMeter, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        } else if (ob.type === 'rect') {
            const [cx, cy] = worldToCanvas(ob.x, ob.y + ob.h, size);
            ctx.fillRect(cx, cy, ob.w * pxPerMeter, ob.h * pxPerMeter);
            ctx.strokeRect(cx, cy, ob.w * pxPerMeter, ob.h * pxPerMeter);
        } else if (ob.type === 'stroke' && ob.points.length > 0) {
            ctx.save();
            ctx.strokeStyle = '#334155';
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.lineWidth = ob.radius * 2 * pxPerMeter;
            ctx.beginPath();
            const [sx, sy] = worldToCanvas(ob.points[0].x, ob.points[0].y, size);
            ctx.moveTo(sx, sy);
            for (let i = 1; i < ob.points.length; i++) {
                const [px, py] = worldToCanvas(ob.points[i].x, ob.points[i].y, size);
                ctx.lineTo(px, py);
            }
            if (ob.points.length === 1) ctx.lineTo(sx + 0.01, sy + 0.01);
            ctx.stroke();
            ctx.restore();
        }
    }

    // Live drag preview for rect / circle
    if (cIsDrawing && cDragStart && cDragCurrent) {
        ctx.save();
        ctx.strokeStyle = '#94a3b8';
        ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
        ctx.setLineDash([4, 4]);
        if (cTool === 'rect') {
            const rx = Math.min(cDragStart.x, cDragCurrent.x);
            const ry = Math.min(cDragStart.y, cDragCurrent.y);
            const rw = Math.abs(cDragCurrent.x - cDragStart.x);
            const rh = Math.abs(cDragCurrent.y - cDragStart.y);
            const [cx, cy] = worldToCanvas(rx, ry + rh, size);
            ctx.fillRect(cx, cy, rw * pxPerMeter, rh * pxPerMeter);
            ctx.strokeRect(cx, cy, rw * pxPerMeter, rh * pxPerMeter);
        } else if (cTool === 'circle') {
            const r = Math.hypot(cDragCurrent.x - cDragStart.x, cDragCurrent.y - cDragStart.y);
            const [cx, cy] = worldToCanvas(cDragStart.x, cDragStart.y, size);
            ctx.beginPath();
            ctx.arc(cx, cy, r * pxPerMeter, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
        ctx.restore();
    }

    // Search edges
    for (const e of cEdges) {
        const [x1, y1] = worldToCanvas(e.x1, e.y1, size);
        const [x2, y2] = worldToCanvas(e.x2, e.y2, size);
        ctx.strokeStyle = e.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    }

    // Visited / Open / Closed nodes (fast batched fillRect)
    const drawDots = (arr, color, r) => {
        if (arr.length === 0) return;
        ctx.fillStyle = color;
        const d = r * 2;
        for (let i = 0; i < arr.length; i++) {
            const [cx, cy] = worldToCanvas(arr[i].x, arr[i].y, size);
            ctx.fillRect(cx - r, cy - r, d, d);
        }
    };
    drawDots(cVisited, 'rgba(59, 130, 246, 0.5)', 2.2);
    drawDots(cClosed, 'rgba(168, 85, 247, 0.55)', 2.2);
    drawDots(cOpen, 'rgba(245, 158, 11, 0.85)', 2.6);

    // Extra lines
    for (const ln of cExtraLines) {
        const [x1, y1] = worldToCanvas(ln.x1, ln.y1, size);
        const [x2, y2] = worldToCanvas(ln.x2, ln.y2, size);
        ctx.save();
        ctx.strokeStyle = ln.color;
        ctx.lineWidth = 1.5;
        if (ln.dashed) ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
    }

    // Reference Path (planned waypoints)
    if (cRefPath.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        for (let i = 0; i < cRefPath.length; i++) {
            const [px, py] = worldToCanvas(cRefPath[i].x, cRefPath[i].y, size);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#fbbf24';
        for (const pt of cRefPath) {
            const [px, py] = worldToCanvas(pt.x, pt.y, size);
            ctx.beginPath();
            ctx.arc(px, py, 3, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }

    // Travelled Vehicle Trajectory
    if (cTrajectory.length > 1) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let i = 0; i < cTrajectory.length; i++) {
            const [px, py] = worldToCanvas(cTrajectory[i].x, cTrajectory[i].y, size);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
    }

    // Extra points
    for (const pt of cExtraPoints) {
        const [px, py] = worldToCanvas(pt.x, pt.y, size);
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(px, py, pt.radius, 0, Math.PI * 2);
        ctx.fill();
    }

    // Start & Goal markers + coordinate labels
    const [sx, sy] = worldToCanvas(cStart.x, cStart.y, size);
    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.arc(sx, sy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ecfdf5';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#6ee7b7';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`S(${cStart.x.toFixed(0)},${cStart.y.toFixed(0)})`, sx + 9, sy - 4);

    const [gx, gy] = worldToCanvas(cGoal.x, cGoal.y, size);
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(gx, gy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fef2f2';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = '#fca5a5';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`G(${cGoal.x.toFixed(0)},${cGoal.y.toFixed(0)})`, gx - 9, gy + 6);

    // Vehicle & Lookahead
    if (cVehicle) {
        const [vx, vy] = worldToCanvas(cVehicle.x, cVehicle.y, size);

        if (cVehicle.lookahead) {
            const [lx, ly] = worldToCanvas(cVehicle.lookahead.x, cVehicle.lookahead.y, size);
            ctx.save();
            ctx.strokeStyle = '#22c55e';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(vx, vy);
            ctx.lineTo(lx, ly);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = '#22c55e';
            ctx.beginPath();
            ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // Top-Down Autonomous Vehicle Sprite
        if (cVehicle.collision) {
            ctx.save();
            ctx.strokeStyle = '#ef4444';
            ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(vx, vy, 22, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }

        ctx.save();
        ctx.translate(vx, vy);
        ctx.rotate(-cVehicle.theta); // canvas Y is inverted

        // Headlight beams
        const beamGrad = ctx.createLinearGradient(14, 0, 44, 0);
        beamGrad.addColorStop(0, 'rgba(250, 204, 21, 0.28)');
        beamGrad.addColorStop(1, 'rgba(250, 204, 21, 0.0)');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(13, -5);
        ctx.lineTo(44, -14);
        ctx.lineTo(44, 14);
        ctx.lineTo(13, 5);
        ctx.closePath();
        ctx.fill();

        // Rear fixed wheels
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(-12, -10.5, 7, 3.2, 1);
        ctx.roundRect(-12, 7.3, 7, 3.2, 1);
        ctx.fill();
        ctx.stroke();

        // Front steerable wheels (left & right)
        for (const wy of [-8.9, 8.9]) {
            ctx.save();
            ctx.translate(8.5, wy);
            ctx.rotate(-cVehicle.steer);
            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(-3.5, -1.6, 7, 3.2, 1);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }

        // Main aerodynamic car body
        const bodyGrad = ctx.createLinearGradient(-15, 0, 15, 0);
        bodyGrad.addColorStop(0, '#0284c7');
        bodyGrad.addColorStop(0.5, '#38bdf8');
        bodyGrad.addColorStop(1, '#7dd3fc');
        ctx.fillStyle = bodyGrad;
        ctx.strokeStyle = '#e0f2fe';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-14, -7.5);
        ctx.lineTo(8, -7.5);
        ctx.quadraticCurveTo(15.5, -6.5, 16, 0);
        ctx.quadraticCurveTo(15.5, 6.5, 8, 7.5);
        ctx.lineTo(-14, 7.5);
        ctx.quadraticCurveTo(-15.5, 0, -14, -7.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Windshield & cabin roof
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.moveTo(-8, -5.2);
        ctx.lineTo(4.5, -5.2);
        ctx.quadraticCurveTo(8, -4.5, 8.5, 0);
        ctx.quadraticCurveTo(8, 4.5, 4.5, 5.2);
        ctx.lineTo(-8, 5.2);
        ctx.closePath();
        ctx.fill();

        // Roof highlight
        ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.beginPath();
        ctx.roundRect(-6.5, -3.6, 8, 7.2, 1.5);
        ctx.fill();

        // Taillights (brighter red when braking)
        const isBraking = (cVehicle.acc || 0) < -0.1;
        ctx.fillStyle = isBraking ? '#ff2d55' : '#ef4444';
        ctx.fillRect(-14.5, -6, 1.8, 3);
        ctx.fillRect(-14.5, 3, 1.8, 3);

        // Headlights
        ctx.fillStyle = '#fef08a';
        ctx.fillRect(13.8, -5.2, 1.6, 2.4);
        ctx.fillRect(13.8, 2.8, 1.6, 2.4);

        ctx.restore();
    }

    ctx.restore(); // unclip
    ctx.restore(); // unscale
}

function updateTelemetryCounts() {
    const nodesEl = $('#tel-nodes');
    const obsEl = $('#tel-obstacles');
    if (nodesEl) nodesEl.textContent = String(cVisited.length + cOpen.length);
    if (obsEl) obsEl.textContent = String(cObstacles.length);
}

function resetTelemetryPanel() {
    const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
    };
    set('#tel-speed', '0.00 m/s');
    set('#tel-acc', '0.00 m/s²');
    set('#tel-steer', '0.0°');
    set('#tel-heading', '0.0°');
    set('#tel-pos', `(${cStart.x.toFixed(1)}, ${cStart.y.toFixed(1)})`);
    set('#tel-lookahead', '(--, --)');
    set('#tel-goal-dist', `${Math.hypot(cGoal.x - cStart.x, cGoal.y - cStart.y).toFixed(2)} m`);
    set('#tel-travelled', '0.00 m');
    set('#tel-sim-time', '0.00 s');
    set('#tel-nodes', '0');
    set('#tel-waypoints', '0');
    set('#tel-obstacles', String(cObstacles.length));

    const speedBar = $('#tel-speed-bar');
    if (speedBar) speedBar.style.width = '0%';
    const steerBar = $('#tel-steer-bar');
    if (steerBar) {
        steerBar.style.left = '50%';
        steerBar.style.width = '0%';
    }
    const accEl = $('#tel-acc');
    if (accEl) accEl.className = 'metric-value';

    const statusEl = $('#tel-status');
    if (statusEl) {
        statusEl.textContent = 'Idle';
        statusEl.className = 'telemetry-status';
    }
}

function updateTelemetryPanel(data) {
    if (!data) return;
    const speed = Number(data.v ?? 0);
    const maxSpeed = Math.max(0.1, Number(data.maxSpeed ?? 20));
    const acc = Number(data.acc ?? 0);
    const steerRad = Number(data.steer ?? 0);
    const steerDeg = steerRad * (180 / Math.PI);
    const headingDeg = ((Number(data.theta ?? 0) * 180 / Math.PI) % 360 + 360) % 360;

    const speedEl = $('#tel-speed');
    if (speedEl) speedEl.textContent = `${speed.toFixed(2)} m/s`;
    const speedBar = $('#tel-speed-bar');
    if (speedBar) speedBar.style.width = `${Math.min(100, Math.max(0, (speed / maxSpeed) * 100)).toFixed(1)}%`;

    const accEl = $('#tel-acc');
    if (accEl) {
        accEl.textContent = `${acc >= 0 ? '+' : ''}${acc.toFixed(2)} m/s²`;
        accEl.className = 'metric-value ' + (acc > 0.05 ? 'acc-pos' : (acc < -0.05 ? 'acc-neg' : ''));
    }

    const steerEl = $('#tel-steer');
    if (steerEl) steerEl.textContent = `${steerDeg >= 0 ? '+' : ''}${steerDeg.toFixed(1)}°`;
    const steerBar = $('#tel-steer-bar');
    if (steerBar) {
        const pct = Math.min(50, Math.abs(steerDeg / 45) * 50);
        if (steerDeg >= 0) {
            steerBar.style.left = '50%';
            steerBar.style.width = `${pct.toFixed(1)}%`;
        } else {
            steerBar.style.left = `${(50 - pct).toFixed(1)}%`;
            steerBar.style.width = `${pct.toFixed(1)}%`;
        }
    }

    const headingEl = $('#tel-heading');
    if (headingEl) headingEl.textContent = `${headingDeg.toFixed(1)}°`;

    if (data.x !== undefined && data.y !== undefined) {
        const posEl = $('#tel-pos');
        if (posEl) posEl.textContent = `(${Number(data.x).toFixed(1)}, ${Number(data.y).toFixed(1)})`;
        const gdEl = $('#tel-goal-dist');
        if (gdEl) gdEl.textContent = `${Math.hypot(cGoal.x - data.x, cGoal.y - data.y).toFixed(2)} m`;
    }

    if (data.lookahead) {
        const laEl = $('#tel-lookahead');
        if (laEl) laEl.textContent = `(${Number(data.lookahead[0]).toFixed(1)}, ${Number(data.lookahead[1]).toFixed(1)})`;
    }

    const travEl = $('#tel-travelled');
    if (travEl) travEl.textContent = `${cTravelledDist.toFixed(2)} m`;

    if (data.simTime !== undefined) {
        const stEl = $('#tel-sim-time');
        if (stEl) stEl.textContent = `${Number(data.simTime).toFixed(2)} s`;
    }

    if (data.status) {
        const statusEl = $('#tel-status');
        if (statusEl) {
            const low = data.status.toLowerCase();
            statusEl.textContent = data.status;
            statusEl.className = 'telemetry-status ' + (low.includes('collision') ? 'error' : (low.includes('reach') ? 'done' : 'running'));
        }
    }
}

// ═══════════════════════════════════════════════════════
//  Console
// ═══════════════════════════════════════════════════════

function clearConsole() {
    $('#console-output').innerHTML = '';
}

function appendToConsole(text, type = 'output') {
    const output = $('#console-output');
    const span = document.createElement('span');
    span.className = `console-line ${type}`;
    span.textContent = text;
    output.appendChild(span);
    output.scrollTop = output.scrollHeight;
}

// ═══════════════════════════════════════════════════════
//  Matplotlib Figure Window & Graph Plotting Engine
// ═══════════════════════════════════════════════════════

const plotState = {
    series: [],
    title: '',
    xlabel: '',
    ylabel: '',
    grid: true,
    aspect: 'auto',
    isMinimized: false,
    isMaximized: false,
    bounds: null
};

function openFigureWindow() {
    // Graph popup disabled; continuous arena handles all visualization
}

function closeFigureWindow() {
    const win = $('#figure-window');
    if (win) win.classList.add('hidden');
}

function minimizeFigureWindow() {
    const win = $('#figure-window');
    if (!win) return;
    plotState.isMinimized = !plotState.isMinimized;
    win.classList.toggle('minimized', plotState.isMinimized);
}

function maximizeFigureWindow() {
    const win = $('#figure-window');
    if (!win) return;
    plotState.isMaximized = !plotState.isMaximized;
    win.classList.toggle('maximized', plotState.isMaximized);
    setTimeout(renderPlotCanvas, 100);
}

function initFigureWindowEvents() {
    const titlebar = $('#figure-titlebar');
    const win = $('#figure-window');
    if (!titlebar || !win) return;

    let isDragging = false;
    let dragStartX = 0, dragStartY = 0;
    let initialWinX = 0, initialWinY = 0;

    titlebar.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.figure-controls') || plotState.isMaximized) return;
        isDragging = true;
        titlebar.setPointerCapture(e.pointerId);
        const rect = win.getBoundingClientRect();
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        initialWinX = rect.left;
        initialWinY = rect.top;
        document.body.style.userSelect = 'none';
    });

    titlebar.addEventListener('pointermove', (e) => {
        if (!isDragging) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        const newLeft = Math.max(10, Math.min(window.innerWidth - win.offsetWidth - 10, initialWinX + dx));
        const newTop  = Math.max(10, Math.min(window.innerHeight - 50, initialWinY + dy));
        win.style.left = newLeft + 'px';
        win.style.top = newTop + 'px';
        win.style.right = 'auto';
        win.style.bottom = 'auto';
    });

    const stopDrag = () => {
        isDragging = false;
        document.body.style.userSelect = '';
    };
    titlebar.addEventListener('pointerup', stopDrag);
    titlebar.addEventListener('pointercancel', stopDrag);

    $('#btn-fig-close')?.addEventListener('click', closeFigureWindow);
    $('#btn-fig-minimize')?.addEventListener('click', minimizeFigureWindow);
    $('#btn-fig-maximize')?.addEventListener('click', maximizeFigureWindow);
    $('#btn-toggle-plot-win')?.addEventListener('click', () => {
        if (win.classList.contains('hidden')) {
            openFigureWindow();
        } else {
            closeFigureWindow();
        }
    });

    $('#btn-fig-clear')?.addEventListener('click', () => {
        plotState.series = [];
        plotState.title = '';
        renderPlotCanvas();
    });

    $('#btn-fig-grid-toggle')?.addEventListener('click', (e) => {
        plotState.grid = !plotState.grid;
        e.currentTarget.classList.toggle('active', plotState.grid);
        renderPlotCanvas();
    });

    $('#btn-fig-home')?.addEventListener('click', () => {
        plotState.aspect = 'auto';
        renderPlotCanvas();
    });

    $('#btn-fig-save')?.addEventListener('click', () => {
        const img = $('#figure-canvas-container img.figure-plot-image');
        if (img && img.src) {
            const link = document.createElement('a');
            link.download = 'figure_1_plot.png';
            link.href = img.src;
            link.click();
            return;
        }
        const canvases = $$('#figure-canvas-container canvas');
        const canvas = canvases.length > 0 ? canvases[canvases.length - 1] : $('#figure-canvas');
        if (!canvas) return;
        const link = document.createElement('a');
        link.download = 'figure_1_plot.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
    });

    const container = $('#figure-canvas-container');
    if (container) {
        container.addEventListener('mousemove', (e) => {
            const canvas = container.querySelector('canvas');
            if (!canvas) return;
            const rect = canvas.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;
            if (px < 0 || px > rect.width || py < 0 || py > rect.height) {
                $('#figure-coords').textContent = 'X: --, Y: --';
                return;
            }
            if (plotState.bounds) {
                const { xmin, xmax, ymin, ymax, ml, mr, mt, mb, w, h } = plotState.bounds;
                const mathX = xmin + ((px - ml) / (w - ml - mr)) * (xmax - xmin);
                const mathY = ymax - ((py - mt) / (h - mt - mb)) * (ymax - ymin);
                $('#figure-coords').textContent = `X: ${mathX.toFixed(2)}, Y: ${mathY.toFixed(2)}`;
            } else {
                const normX = (px / rect.width) * 45;
                const normY = (1 - py / rect.height) * 45;
                $('#figure-coords').textContent = `X: ${normX.toFixed(1)}, Y: ${normY.toFixed(1)}`;
            }
        });
        container.addEventListener('mouseleave', () => {
            $('#figure-coords').textContent = 'X: --, Y: --';
        });
    }
}

function parsePlotFormat(fmt, options = {}) {
    let color = options.color || '#38bdf8';
    let lineStyle = '-';
    let marker = '';

    const colorMap = {
        'b': '#38bdf8', 'r': '#ef4444', 'g': '#22c55e', 'c': '#06b6d4',
        'm': '#d946ef', 'y': '#eab308', 'k': '#94a3b8', 'w': '#f8fafc'
    };

    if (fmt && typeof fmt === 'string') {
        let remaining = fmt;
        for (const [key, val] of Object.entries(colorMap)) {
            if (remaining.includes(key)) {
                color = val;
                remaining = remaining.replace(key, '');
                break;
            }
        }
        if (remaining.includes('--')) {
            lineStyle = '--';
            remaining = remaining.replace('--', '');
        } else if (remaining.includes('-.')) {
            lineStyle = '-.';
            remaining = remaining.replace('-.', '');
        } else if (remaining.includes('-')) {
            lineStyle = '-';
            remaining = remaining.replace('-', '');
        } else if (remaining.includes(':')) {
            lineStyle = ':';
            remaining = remaining.replace(':', '');
        } else {
            lineStyle = 'none';
        }

        const markerChars = ['o', 's', '^', 'x', '+', '.', 'd'];
        for (const m of markerChars) {
            if (remaining.includes(m)) {
                marker = m;
                break;
            }
        }
    }

    return {
        color: options.color || color,
        lineStyle: lineStyle,
        marker: marker,
        lineWidth: options.linewidth || 2,
        markerSize: options.markersize || 6,
        label: options.label || ''
    };
}

function addPlotSeries(xArr, yArr, fmt = '-', options = {}) {
    const parsed = parsePlotFormat(fmt, options);
    plotState.series.push({
        x: Array.from(xArr),
        y: Array.from(yArr),
        ...parsed
    });
    renderPlotCanvas();
}

function renderPlotCanvas() {
    const canvas = $('#figure-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const container = canvas.parentElement;
    const w = container.clientWidth || 600;
    const h = container.clientHeight || 480;
    const dpr = window.devicePixelRatio || 1;

    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.resetTransform?.();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);

    const ml = 50;
    const mr = 25;
    const mt = 35;
    const mb = 45;
    const plotW = w - ml - mr;
    const plotH = h - mt - mb;

    if (plotW <= 0 || plotH <= 0) return;

    let allX = [];
    let allY = [];
    for (const s of plotState.series) {
        allX.push(...s.x);
        allY.push(...s.y);
    }

    let xmin = allX.length ? Math.min(...allX) : 0;
    let xmax = allX.length ? Math.max(...allX) : 10;
    let ymin = allY.length ? Math.min(...allY) : 0;
    let ymax = allY.length ? Math.max(...allY) : 10;

    if (xmin === xmax) { xmin -= 1; xmax += 1; }
    if (ymin === ymax) { ymin -= 1; ymax += 1; }

    const dx = (xmax - xmin) * 0.1 || 1;
    const dy = (ymax - ymin) * 0.1 || 1;
    xmin -= dx; xmax += dx;
    ymin -= dy; ymax += dy;

    if (plotState.aspect === 'equal') {
        const spanX = xmax - xmin;
        const spanY = ymax - ymin;
        const scaleX = plotW / spanX;
        const scaleY = plotH / spanY;
        if (scaleX < scaleY) {
            const newSpanY = plotH / scaleX;
            const midY = (ymin + ymax) / 2;
            ymin = midY - newSpanY / 2;
            ymax = midY + newSpanY / 2;
        } else {
            const newSpanX = plotW / scaleY;
            const midX = (xmin + xmax) / 2;
            xmin = midX - newSpanX / 2;
            xmax = midX + newSpanX / 2;
        }
    }

    plotState.bounds = { xmin, xmax, ymin, ymax, ml, mr, mt, mb, w, h };

    const toScreenX = (x) => ml + ((x - xmin) / (xmax - xmin)) * plotW;
    const toScreenY = (y) => mt + plotH - ((y - ymin) / (ymax - ymin)) * plotH;

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(ml, mt, plotW, plotH);

    if (plotState.grid) {
        const numTicks = 6;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = '10px "JetBrains Mono", monospace';

        for (let i = 0; i <= numTicks; i++) {
            const frac = i / numTicks;
            const val = xmin + frac * (xmax - xmin);
            const sx = toScreenX(val);

            ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(sx, mt);
            ctx.lineTo(sx, mt + plotH);
            ctx.stroke();

            ctx.fillStyle = '#64748b';
            ctx.fillText(val.toFixed(1), sx, mt + plotH + 7);
        }

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i <= numTicks; i++) {
            const frac = i / numTicks;
            const val = ymin + frac * (ymax - ymin);
            const sy = toScreenY(val);

            ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(ml, sy);
            ctx.lineTo(ml + plotW, sy);
            ctx.stroke();

            ctx.fillStyle = '#64748b';
            ctx.fillText(val.toFixed(1), ml - 7, sy);
        }
        ctx.setLineDash([]);
    }

    if (plotState.title) {
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 12.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(plotState.title, ml + plotW / 2, mt - 8);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(ml, mt, plotW, plotH);
    ctx.clip();

    for (const s of plotState.series) {
        if (!s.x.length || !s.y.length) continue;

        if (s.lineStyle !== 'none' && s.x.length > 1) {
            ctx.strokeStyle = s.color;
            ctx.lineWidth = s.lineWidth;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            if (s.lineStyle === '--') ctx.setLineDash([7, 5]);
            else if (s.lineStyle === ':') ctx.setLineDash([2, 3]);
            else if (s.lineStyle === '-.') ctx.setLineDash([7, 3, 2, 3]);
            else ctx.setLineDash([]);

            ctx.beginPath();
            ctx.moveTo(toScreenX(s.x[0]), toScreenY(s.y[0]));
            for (let i = 1; i < s.x.length; i++) {
                ctx.lineTo(toScreenX(s.x[i]), toScreenY(s.y[i]));
            }
            ctx.stroke();
            ctx.setLineDash([]);
        }

        if (s.marker) {
            ctx.fillStyle = s.color;
            ctx.strokeStyle = '#090d16';
            ctx.lineWidth = 1.2;
            const r = s.markerSize / 2;

            for (let i = 0; i < s.x.length; i++) {
                const sx = toScreenX(s.x[i]);
                const sy = toScreenY(s.y[i]);

                ctx.beginPath();
                if (s.marker === 'o') {
                    ctx.arc(sx, sy, r, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.stroke();
                } else if (s.marker === 's') {
                    ctx.rect(sx - r, sy - r, r * 2, r * 2);
                    ctx.fill();
                    ctx.stroke();
                } else if (s.marker === '^') {
                    ctx.moveTo(sx, sy - r);
                    ctx.lineTo(sx - r, sy + r);
                    ctx.lineTo(sx + r, sy + r);
                    ctx.closePath();
                    ctx.fill();
                    ctx.stroke();
                } else if (s.marker === 'x' || s.marker === '+') {
                    ctx.strokeStyle = s.color;
                    ctx.lineWidth = 1.8;
                    const d = r * 0.9;
                    if (s.marker === 'x') {
                        ctx.moveTo(sx - d, sy - d); ctx.lineTo(sx + d, sy + d);
                        ctx.moveTo(sx + d, sy - d); ctx.lineTo(sx - d, sy + d);
                    } else {
                        ctx.moveTo(sx, sy - d); ctx.lineTo(sx, sy + d);
                        ctx.moveTo(sx - d, sy); ctx.lineTo(sx + d, sy);
                    }
                    ctx.stroke();
                } else {
                    ctx.arc(sx, sy, 2, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        }
    }

    ctx.restore();
}

function preprocessPythonPlotCode(code) {
    if (!code.includes('plt.pause')) {
        return code;
    }

    let lines = code.split('\n');
    let funcsToAwait = new Set();
    let currentFunc = null;

    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        let defMatch = line.match(/^(\s*)def\s+([a-zA-Z0-9_]+)\s*\(/);
        if (defMatch) {
            currentFunc = defMatch[2];
        } else if (line.trim() && !line.startsWith(' ') && !line.startsWith('\t') && !line.startsWith('#')) {
            currentFunc = null;
        }
        if (line.includes('plt.pause') && currentFunc) {
            funcsToAwait.add(currentFunc);
        }
    }

    let modifiedLines = [];
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        let defMatch = line.match(/^(\s*)def\s+([a-zA-Z0-9_]+)\s*\(/);
        if (defMatch && funcsToAwait.has(defMatch[2])) {
            line = line.replace(/^(\s*)def\s+/, '$1async def ');
        }
        if (line.includes('plt.pause') && !line.includes('await plt.pause')) {
            line = line.replace(/plt\.pause\s*\(/g, 'await plt.pause(');
        }
        for (let fn of funcsToAwait) {
            // Direct call: bycycle(...)
            let directRegex = new RegExp(`^(\\s*)(${fn})\\s*\\(`);
            if (directRegex.test(line) && !line.includes('await') && !line.includes('def ')) {
                line = line.replace(directRegex, '$1await $2(');
            }
            // Assigned call: res = bycycle(...)
            let assignRegex = new RegExp(`^(\\s*[a-zA-Z0-9_,\\s]+\\s*=\\s*)(${fn})\\s*\\(`);
            if (assignRegex.test(line) && !line.includes('await') && !line.includes('def ')) {
                line = line.replace(assignRegex, '$1await $2(');
            }
        }
        modifiedLines.push(line);
    }

    return modifiedLines.join('\n');
}

// ═══════════════════════════════════════════════════════
//  Pyodide / Python Integration
// ═══════════════════════════════════════════════════════

async function initPyodide() {
    try {
        pyodide = await loadPyodide({
            indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/',
        });
        window.pyodide = pyodide;
        globalThis.pyodide = pyodide;

        // Target for Pyodide Matplotlib rendering
        document.pyodideMplTarget = document.getElementById('figure-canvas-container');

        // Preload NumPy and Matplotlib in background so user scripts start instantly
        pyodide.loadPackage(['numpy', 'matplotlib']).catch(e => console.warn('Preload deferred:', e));

        // Expose JS functions to Python via globalThis
        setupGlobalBridge();

        // Define the Visualizer class in Python
        await pyodide.runPythonAsync(getPythonSetup());

        setStatusReady();
    } catch (err) {
        console.error('Pyodide init error:', err);
        setLoaderStatus('⚠ Failed to load Python runtime. Check your connection.', 0);
        appendToConsole('❌ Failed to initialize Python: ' + err.message, 'error');
    }
}

function setupGlobalBridge() {
    // Stop flag
    globalThis._executionStopped = false;

    // Console output bridge
    globalThis._consolePrint = function(text) {
        appendToConsole(text, 'output');
    };
    globalThis._consoleError = function(text) {
        appendToConsole(text, 'error');
    };

    // Matplotlib & Figure Window Plot Bridges
    globalThis._openFigure = function(title) {
        openFigureWindow(title);
    };
    globalThis._clearPlot = function() {
        plotState.series = [];
        renderPlotCanvas();
    };
    globalThis._plotSeries = function(xArr, yArr, fmt, opts) {
        addPlotSeries(xArr, yArr, fmt, opts);
    };
    globalThis._setPlotTitle = function(title) {
        plotState.title = String(title);
        renderPlotCanvas();
    };
    globalThis._setPlotXLabel = function(lbl) {
        plotState.xlabel = String(lbl);
        renderPlotCanvas();
    };
    globalThis._setPlotYLabel = function(lbl) {
        plotState.ylabel = String(lbl);
        renderPlotCanvas();
    };
    globalThis._setPlotAspect = function(aspect) {
        plotState.aspect = String(aspect);
        renderPlotCanvas();
    };
    globalThis._setPlotGrid = function(show) {
        plotState.grid = Boolean(show);
        renderPlotCanvas();
    };
    globalThis._plotPause = function(ms) {
        renderPlotCanvas();
        return new Promise(resolve => setTimeout(resolve, ms));
    };
    globalThis._updateFigureImage = function(dataUrl) {
        const container = document.getElementById('figure-canvas-container');
        if (!container) return;
        let img = container.querySelector('img.figure-plot-image');
        if (!img) {
            container.innerHTML = '';
            img = document.createElement('img');
            img.className = 'figure-plot-image';
            img.alt = 'Figure Plot';
            container.appendChild(img);
        }
        img.src = dataUrl;
    };

    // Grid info bridge
    globalThis._getCoordOrigin = function() {
        return coordOrigin;
    };
    globalThis._getGridState = function() {
        if (coordOrigin === 'bottom-left') {
            const result = [];
            for (let x = 0; x < gridCols; x++) {
                const colArr = [];
                for (let y = 0; y < gridRows; y++) {
                    const r = gridRows - 1 - y;
                    const c = x;
                    const val = gridState[r][c];
                    colArr.push(val === -1 ? -1 : (isWeightsEnabled ? terrainWeights[val] : 1));
                }
                result.push(colArr);
            }
            return result;
        } else {
            return gridState.map(row => row.map(cell => {
                if (cell === -1) return -1;
                return isWeightsEnabled ? terrainWeights[cell] : 1;
            }));
        }
    };
    globalThis._getStartNode = function() {
        return toCoord(startNode[0], startNode[1]);
    };
    globalThis._getGoalNode = function() {
        return toCoord(goalNode[0], goalNode[1]);
    };
    globalThis._getGridSize = function() {
        return [gridRows, gridCols];
    };

    // Visualization bridge
    globalThis._setCellViz = function(row, col, state) {
        const cell = cellElements[row]?.[col];
        if (!cell) return;
        // Don't override start/goal
        if (cell.classList.contains('start') || cell.classList.contains('goal')) return;
        // Remove viz classes only
        cell.classList.remove('visited', 'open', 'closed', 'path');
        if (state) cell.classList.add(state);
    };

    // Path highlight bridge
    globalThis._setPathViz = function(pathArray) {
        for (let i = 0; i < pathArray.length; i++) {
            const node = pathArray[i];
            globalThis._setCellViz(node[0], node[1], 'path');
        }
    };

    // Robot bridge
    globalThis._moveRobotTo = function(row, col) {
        showRobotAt(row, col);
    };

    // Async sleep bridge — returns a JS Promise
    globalThis._asyncSleep = function(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    };

    // ─── Continuous Space Bridges ───
    globalThis._getArenaMode = () => arenaMode;
    globalThis._getWorldBounds = () => [worldWidth, worldHeight];
    globalThis._getContinuousStart = () => [cStart.x, cStart.y];
    globalThis._getContinuousGoal = () => [cGoal.x, cGoal.y];
    globalThis._getContinuousObstacles = () => cObstacles;
    globalThis._isCollision = (x, y, margin = 0) => pointInObstacle(x, y, margin);
    globalThis._isLineFree = (x1, y1, x2, y2, margin = 0) => !segmentIntersectsObstacle(x1, y1, x2, y2, margin);

    globalThis._cAddVisited = (x, y) => {
        cVisited.push({ x, y });
        updateTelemetryCounts();
        scheduleContinuousRender();
    };
    globalThis._cAddOpen = (x, y) => {
        cOpen.push({ x, y });
        updateTelemetryCounts();
        scheduleContinuousRender();
    };
    globalThis._cAddClosed = (x, y) => {
        cClosed.push({ x, y });
        scheduleContinuousRender();
    };
    globalThis._cAddEdge = (x1, y1, x2, y2, color) => {
        cEdges.push({ x1, y1, x2, y2, color: color || 'rgba(148, 163, 184, 0.35)' });
        scheduleContinuousRender();
    };
    globalThis._cSetPath = (pts) => {
        cRefPath = [];
        for (let i = 0; i < pts.length; i++) {
            cRefPath.push({ x: Number(pts[i][0]), y: Number(pts[i][1]) });
        }
        const wpEl = $('#tel-waypoints');
        if (wpEl) wpEl.textContent = String(cRefPath.length);
        scheduleContinuousRender();
    };
    globalThis._cAddPoint = (x, y, color, radius) => {
        cExtraPoints.push({ x, y, color: color || '#22c55e', radius: radius || 4 });
        scheduleContinuousRender();
    };
    globalThis._cAddLine = (x1, y1, x2, y2, color, dashed) => {
        cExtraLines.push({ x1, y1, x2, y2, color: color || '#22c55e', dashed: !!dashed });
        scheduleContinuousRender();
    };
    globalThis._cUpdateVehicle = (x, y, theta, steer, v, acc, lx, ly, hasLookahead, status, simTime, maxSpeed) => {
        if (cVehicle) {
            cTravelledDist += Math.hypot(x - cVehicle.x, y - cVehicle.y);
        }
        const hit = pointInObstacle(x, y, 0.4);
        cVehicle = {
            x, y, theta, steer, v, acc,
            collision: hit,
            lookahead: hasLookahead ? { x: lx, y: ly } : null
        };
        if (cTrajectory.length === 0 || Math.hypot(x - cTrajectory[cTrajectory.length - 1].x, y - cTrajectory[cTrajectory.length - 1].y) >= 0.15) {
            cTrajectory.push({ x, y });
        }
        updateTelemetryPanel({
            x, y, theta, steer, v, acc,
            lookahead: hasLookahead ? [lx, ly] : null,
            status: hit ? 'Collision!' : status,
            simTime, maxSpeed
        });
        if (hit) {
            renderContinuousCanvas();
            return true;
        }
        scheduleContinuousRender();
        return false;
    };
    globalThis._cSetTelemetry = (obj) => {
        updateTelemetryPanel(obj);
    };
}

function getPythonSetup() {
    return `
import sys
import asyncio
from js import (
    _executionStopped, _consolePrint, _consoleError, _getCoordOrigin,
    _getGridState, _getStartNode, _getGoalNode, _getGridSize,
    _setCellViz, _setPathViz, _moveRobotTo, _asyncSleep,
    _getArenaMode, _getWorldBounds, _getContinuousStart, _getContinuousGoal,
    _getContinuousObstacles, _isCollision, _isLineFree,
    _cAddVisited, _cAddOpen, _cAddClosed, _cAddEdge, _cSetPath,
    _cAddPoint, _cAddLine, _cUpdateVehicle, _cSetTelemetry
)
from pyodide.ffi import to_js
import pyodide

# Shim pyodide.loadPackage so user code calling await pyodide.loadPackage(...) succeeds cleanly
async def _pyodide_loadPackage(packages, *args, **kwargs):
    import js
    if hasattr(js, 'pyodide') and hasattr(js.pyodide, 'loadPackage'):
        from pyodide.ffi import to_js
        await js.pyodide.loadPackage(to_js(packages))

pyodide.loadPackage = _pyodide_loadPackage

# ─── Redirect stdout/stderr ───
class _StdoutCapture:
    def write(self, text):
        if text and text != '\\n':
            _consolePrint(str(text))
        elif text == '\\n':
            _consolePrint('')
    def flush(self):
        pass

class _StderrCapture:
    def write(self, text):
        if text:
            _consoleError(str(text))
    def flush(self):
        pass

sys.stdout = _StdoutCapture()
sys.stderr = _StderrCapture()

class _GridProxy(list):
    def __init__(self, data, origin_mode, rows, cols):
        super().__init__(data)
        self.origin = origin_mode
        self.rows = rows
        self.cols = cols
    def __getitem__(self, idx):
        if isinstance(idx, tuple) and len(idx) == 2:
            a, b = int(idx[0]), int(idx[1])
            return super().__getitem__(a)[b]
        return super().__getitem__(int(idx))

# ─── Visualizer API ───
class Visualizer:
    """
    Visualization API for AlgoCode.
    This class contains NO pathfinding logic.
    It only updates the visual display.
    """

    def _check_stopped(self):
        import js
        if js._executionStopped:
            raise InterruptedError("Execution stopped by user")

    def _to_dom(self, node):
        import js
        origin = str(js._getCoordOrigin())
        if origin == 'bottom-left':
            x = int(node[0])
            y = int(node[1])
            size = js._getGridSize()
            rows = int(size[0])
            r = rows - 1 - y
            c = x
            return r, c
        else:
            return int(node[0]), int(node[1])

    def get_origin(self):
        """Returns the current coordinate origin: 'bottom-left' or 'top-left'."""
        self._check_stopped()
        import js
        return str(js._getCoordOrigin())

    # ── Grid Info ──

    def get_grid(self):
        """Returns the grid as a 2D Python list. 0 = empty, 1 = wall."""
        self._check_stopped()
        import js
        grid_js = js._getGridState()
        origin = str(js._getCoordOrigin())
        size = js._getGridSize()
        return _GridProxy(grid_js.to_py(), origin, int(size[0]), int(size[1]))

    def get_mode(self):
        """Returns 'continuous' or 'grid'."""
        self._check_stopped()
        return str(_getArenaMode())

    def get_bounds(self):
        """Returns (width, height) of the continuous space in meters."""
        self._check_stopped()
        res = _getWorldBounds()
        return (float(res[0]), float(res[1]))

    def get_obstacles(self):
        """Returns list of continuous obstacles."""
        self._check_stopped()
        return _getContinuousObstacles().to_py()

    def is_collision(self, x, y, margin=0.0):
        """Returns True if (x, y) is outside bounds or within margin of any obstacle."""
        self._check_stopped()
        return bool(_isCollision(float(x), float(y), float(margin)))

    def is_line_free(self, x1, y1, x2, y2, margin=0.0):
        """Returns True if the straight segment (x1,y1)->(x2,y2) is collision-free."""
        self._check_stopped()
        return bool(_isLineFree(float(x1), float(y1), float(x2), float(y2), float(margin)))

    def get_start(self):
        """Returns start coordinates: (x, y) floats in continuous mode, or grid tuple in grid mode."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            res = _getContinuousStart()
            return (float(res[0]), float(res[1]))
        result = _getStartNode()
        return tuple(result.to_py())

    def get_goal(self):
        """Returns goal coordinates: (x, y) floats in continuous mode, or grid tuple in grid mode."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            res = _getContinuousGoal()
            return (float(res[0]), float(res[1]))
        result = _getGoalNode()
        return tuple(result.to_py())

    def get_grid_size(self):
        """Returns (rows, cols) of the grid."""
        self._check_stopped()
        result = _getGridSize()
        return tuple(result.to_py())

    # ── Visualization (synchronous) ──

    def visit(self, node):
        """Mark a node as visited (blue)."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            _cAddVisited(float(node[0]), float(node[1]))
            return
        r, c = self._to_dom(node)
        _setCellViz(r, c, 'visited')

    def open(self, node):
        """Mark a node as open/frontier (amber)."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            _cAddOpen(float(node[0]), float(node[1]))
            return
        r, c = self._to_dom(node)
        _setCellViz(r, c, 'open')

    def close(self, node):
        """Mark a node as closed/explored (purple)."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            _cAddClosed(float(node[0]), float(node[1]))
            return
        r, c = self._to_dom(node)
        _setCellViz(r, c, 'closed')

    def draw_edge(self, p1, p2, color=None):
        """Draw a search tree edge between two continuous points."""
        self._check_stopped()
        _cAddEdge(float(p1[0]), float(p1[1]), float(p2[0]), float(p2[1]), color)

    def draw_point(self, x, y, color='#22c55e', radius=4):
        """Draw a marker point in continuous space."""
        self._check_stopped()
        _cAddPoint(float(x), float(y), str(color), float(radius))

    def draw_line(self, x1, y1, x2, y2, color='#22c55e', dashed=True):
        """Draw a line segment in continuous space."""
        self._check_stopped()
        _cAddLine(float(x1), float(y1), float(x2), float(y2), str(color), bool(dashed))

    def path(self, path_list):
        """Highlight the final path. Accepts a list of (x, y) tuples."""
        self._check_stopped()
        if str(_getArenaMode()) == 'continuous':
            pts = [[float(p[0]), float(p[1])] for p in path_list]
            _cSetPath(to_js(pts))
            return
        for node in path_list:
            r, c = self._to_dom(node)
            _setCellViz(r, c, 'path')

    def update_vehicle(self, x, y, theta, steer=0.0, v=0.0, acc=0.0, lookahead=None, status=None, sim_time=None, max_speed=20.0):
        """Update vehicle pose, trajectory, lookahead point, and side telemetry panel."""
        self._check_stopped()
        has_la = lookahead is not None
        lx = float(lookahead[0]) if has_la else 0.0
        ly = float(lookahead[1]) if has_la else 0.0
        st = str(status) if status is not None else "Running"
        sim_t = float(sim_time) if sim_time is not None else 0.0
        hit = bool(_cUpdateVehicle(
            float(x), float(y), float(theta), float(steer),
            float(v), float(acc), lx, ly, has_la, st, sim_t, float(max_speed)
        ))
        if hit:
            raise RuntimeError(f"CollisionError: Vehicle hit an obstacle at ({float(x):.2f}, {float(y):.2f})")

    def set_telemetry(self, **kwargs):
        """Update telemetry panel values directly."""
        self._check_stopped()
        _cSetTelemetry(to_js(kwargs))

    # ── Animation (async) ──

    async def sleep(self, ms):
        """Pause execution for ms milliseconds. Allows visual updates. Use with 'await'."""
        self._check_stopped()
        import js
        # Break into chunks for responsive stopping
        self._step_count = 0
        chunk = 50
        remaining = ms
        while remaining > 0:
            wait = min(chunk, remaining)
            await js._asyncSleep(wait)
            remaining -= chunk
            self._check_stopped()

    async def move_robot(self, path_list, delay=60):
        """
        Animate a robot moving along the given path.
        path_list: list of coordinate tuples
        delay: milliseconds between each step (default 60)
        Use with 'await'.
        """
        self._check_stopped()
        import js
        for node in path_list:
            r, c = self._to_dom(node)
            js._moveRobotTo(r, c)
            await self.sleep(delay)

# Create the global visualizer instance
visualizer = Visualizer()
`;
}

// ═══════════════════════════════════════════════════════
//  Code Execution
// ═══════════════════════════════════════════════════════

async function onRun() {
    if (isRunning) return;
    if (currentLanguage === 'python' && !pyodide) return;

    const code = editor.getValue();
    if (!code.trim()) {
        appendToConsole('⚠ No code to execute.', 'warning');
        return;
    }

    // Prepare
    isRunning = true;
    executionStopped = false;
    globalThis._executionStopped = false;
    updateUIForRunning();
    clearVisualization();
    clearConsole();
    editor.getSession().clearAnnotations();
    appendToConsole(`Running algorithm (${currentLanguage === 'python' ? 'Python' : 'C++'})…\n`, 'info');

    // Timer
    executionStartTime = performance.now();
    startExecutionTimer();

    try {
        if (currentLanguage === 'python') {
            await runPython(code);
        } else {
            await runCpp(code);
        }

        if (!executionStopped) {
            const elapsed = ((performance.now() - executionStartTime) / 1000).toFixed(2);
            appendToConsole(`\nExecution completed in ${elapsed}s`, 'success');
        }
    } catch (err) {
        if (executionStopped) {
            appendToConsole('\nExecution stopped by user.', 'warning');
        } else if (currentLanguage === 'python') {
            handlePythonError(err);
        } else {
            handleCppError(err);
        }
    } finally {
        isRunning = false;
        stopExecutionTimer();
        updateUIForStopped();
    }
}

async function runPython(code) {
    // 1. Automatically detect & load any imported packages from Pyodide (e.g. numpy, matplotlib, scipy, pandas, etc.)
    if (pyodide.loadPackagesFromImports) {
        try {
            await pyodide.loadPackagesFromImports(code, {
                messageCallback: (msg) => {
                    if (msg && !msg.includes('already loaded')) {
                        appendToConsole('📦 ' + msg, 'info');
                    }
                },
                errorCallback: (err) => {
                    appendToConsole('⚠ ' + err, 'warning');
                }
            });
        } catch (pkgErr) {
            console.warn('Package load notice:', pkgErr);
        }
    }

    // 2. If code uses matplotlib / plotting, configure target & open Figure Window
    const usesPlotting = code.includes('plt.') || code.includes('matplotlib') || code.includes('pyplot');
    if (usesPlotting) {
        // Keep matplotlib plt.show / plt.pause harmless without opening a popup window
        await pyodide.runPythonAsync(`
import js
import matplotlib.pyplot as plt

def _safe_plt_show(*args, **kwargs):
    pass
plt.show = _safe_plt_show

async def _async_pause(interval=0.001):
    if js._executionStopped:
        raise InterruptedError("Execution stopped by user")
    await js._asyncSleep(4)
plt.pause = _async_pause
`);
    }

    // 3. Preprocess code for async plt.pause if needed (converts sync def to async def & await plt.pause)
    const processedCode = preprocessPythonPlotCode(code);

    // 4. Setup Python environment
    await pyodide.runPythonAsync(`
import sys
import pyodide
from pyodide.ffi import to_js

sys.stdout = _StdoutCapture()
sys.stderr = _StderrCapture()
visualizer._stopped = False
visualizer._step_count = 0
sys.settrace(None)

async def _pyodide_loadPackage(packages, *args, **kwargs):
    import js
    if hasattr(js, 'pyodide') and hasattr(js.pyodide, 'loadPackage'):
        await js.pyodide.loadPackage(to_js(packages))

pyodide.loadPackage = _pyodide_loadPackage
`);

    // 5. Only set loop guard for standard grid algorithms (sys.settrace slows continuous loops ~30x)
    if (!usesPlotting && arenaMode !== 'continuous') {
        await pyodide.runPythonAsync(`
def _infinite_loop_guard(frame, event, arg):
    if event == 'line':
        visualizer._step_count += 1
        if visualizer._step_count > 1000000:
            raise TimeoutError("Execution exceeded step limit (infinite loop detected).")
    return _infinite_loop_guard
sys.settrace(_infinite_loop_guard)
`);
    }

    // 6. Execute user code
    await pyodide.runPythonAsync(processedCode);

    // 7. If figure was plotted without explicit plt.show() or in interactive mode, display it
    if (usesPlotting) {
        await pyodide.runPythonAsync(`
try:
    import matplotlib.pyplot as plt
    if plt.get_fignums():
        _render_current_fig()
except Exception:
    pass
`);
    }
}

function onStop() {
    if (!isRunning) return;
    executionStopped = true;
    globalThis._executionStopped = true;
    if (typeof cppWorker !== 'undefined' && cppWorker) {
        cppWorker.terminate();
        cppWorker = null;
        appendToConsole('\nC++ Execution stopped by user.', 'warning');
    }
}

function handlePythonError(err) {
    const msg = err.message || String(err);
    appendToConsole('\nError:\n' + msg, 'error');

    // Try to extract line number for editor annotation
    const lineMatch = msg.match(/File "<exec>", line (\d+)/);
    if (lineMatch) {
        const lineNum = parseInt(lineMatch[1]);
        // Extract last line of traceback as summary
        const lines = msg.trim().split('\n');
        const summary = lines[lines.length - 1] || 'Error';
        editor.getSession().setAnnotations([{
            row: lineNum - 1,
            column: 0,
            type: 'error',
            text: summary,
        }]);
    }
}

function handleCppError(err) {
    const msg = err.message || String(err);
    appendToConsole('\nC++ Error:\n' + msg, 'error');

    // Try to extract line number from JSCPP error messages
    const lineMatch = msg.match(/line\s*(\d+)/i);
    if (lineMatch) {
        const lineNum = parseInt(lineMatch[1]);
        editor.getSession().setAnnotations([{
            row: lineNum - 1,
            column: 0,
            type: 'error',
            text: msg.split('\n')[0] || 'Error',
        }]);
    }
}

// ═══════════════════════════════════════════════════════
//  C++ Execution Engine (JSCPP)
// ═══════════════════════════════════════════════════════


let cppWorker = null;

async function runCpp(userCode) {
    if (typeof JSCPP === 'undefined' && !window.Worker) {
        throw new Error('JSCPP library or Worker not supported.');
    }

    let processedCode = preprocessCppCode(userCode);

    if (cppWorker) {
        cppWorker.terminate();
    }
    
    // Fallback if running on local file:// without server (workers require HTTP)
    if (window.location.protocol === 'file:') {
        appendToConsole('⚠ Warning: Web Workers not supported on file://. Running synchronously...\n', 'warning');
        return runCppSync(userCode);
    }

    cppWorker = new Worker('jscpp_worker.js');

    return new Promise((resolve, reject) => {
        cppWorker.onmessage = async function(e) {
            const data = e.data;
            flushCppOutput(data.outputLines);
            if (data.success) {
                if (data.vizCommands && data.vizCommands.length > 0) {
                    appendToConsole(`\nReplaying ${data.vizCommands.length} visualization steps…`, 'info');
                    await replayVizCommands(data.vizCommands);
                }
                resolve();
            } else {
                reject(new Error(data.error));
            }
        };
        cppWorker.onerror = function(err) {
            reject(new Error("Worker error: " + err.message));
        };
        cppWorker.postMessage({ code: processedCode });
    });
}

async function runCppSync(userCode) {
    // Collect viz commands for batched replay
    const vizCommands = [];

    let processedCode = preprocessCppCode(userCode);
    const outputLines = [];
    const config = {
        stdio: {
            write: function(s) {
                const str = String(s);
                if (str.startsWith('__VIZ__:')) {
                    vizCommands.push(str.substring(8).trim().split(':'));
                } else {
                    outputLines.push(str);
                }
            }
        },
        unsigned_overflow: 'warn',
    };

    try {
        JSCPP.run(processedCode, '', config);
    } catch (e) {
        flushCppOutput(outputLines);
        throw e;
    }

    flushCppOutput(outputLines);
    if (vizCommands.length > 0) {
        appendToConsole(`\nReplaying ${vizCommands.length} visualization steps…`, 'info');
        await replayVizCommands(vizCommands);
    }
}
function flushCppOutput(outputLines) {
    // Join and split by newlines to get proper lines
    const fullText = outputLines.join('');
    if (!fullText) return;
    const lines = fullText.split('\n');
    for (const line of lines) {
        if (line !== '') {
            appendToConsole(line, 'output');
        }
    }
}

function preprocessCppCode(code) {
    // Convert our high-level C++ API calls to cout-based markers that JSCPP can handle
    // This is the transpilation layer

    const startCoord = toCoord(startNode[0], startNode[1]);
    const goalCoord = toCoord(goalNode[0], goalNode[1]);

    // Build the bridge: inject helper functions that output special markers
    // JSCPP supports basic function definitions, arrays, loops, etc.
    const bridgeCode = `
#include <iostream>
#include <cstdlib>
using namespace std;

// ═══ AlgoCode Bridge Functions ═══

// Grid data (injected at runtime)
${generateGridDataCode()}

#define get_start(r, c) r = ${startCoord[0]}; c = ${startCoord[1]}
#define get_goal(r, c) r = ${goalCoord[0]}; c = ${goalCoord[1]}
#define get_grid_size(r, c) r = ${gridRows}; c = ${gridCols}

void visit(int r, int c) { cout << "__VIZ__:visit:" << r << ":" << c << endl; }
void open_node(int r, int c) { cout << "__VIZ__:open:" << r << ":" << c << endl; }
void close_node(int r, int c) { cout << "__VIZ__:close:" << r << ":" << c << endl; }
void mark_path(int r, int c) { cout << "__VIZ__:path:" << r << ":" << c << endl; }
void viz_sleep(int ms) { cout << "__VIZ__:sleep:" << ms << ":0" << endl; }
void move_robot_to(int r, int c) { cout << "__VIZ__:robot:" << r << ":" << c << endl; }

`;

    // Strip any #include and using namespace from user code since we provide them
    let cleanedCode = code
        .replace(/^\s*#include\s*<[^>]+>\s*$/gm, '// (include handled by bridge)')
        .replace(/^\s*using\s+namespace\s+std\s*;\s*$/gm, '// (namespace handled by bridge)');

    return bridgeCode + cleanedCode;
}

function generateGridDataCode() {
    let code = '';
    if (coordOrigin === 'bottom-left') {
        code += `int _grid_data[${gridCols}][${gridRows}] = {\n`;
        for (let x = 0; x < gridCols; x++) {
            code += '    {';
            for (let y = 0; y < gridRows; y++) {
                const r = gridRows - 1 - y;
                const c = x;
                code += gridState[r][c];
                if (y < gridRows - 1) code += ',';
            }
            code += '}';
            if (x < gridCols - 1) code += ',';
            code += '\n';
        }
        code += `};\n\n`;
        code += `int get_grid_cell(int x, int y) { return _grid_data[x][y]; }\n`;
    } else {
        code += `int _grid_data[${gridRows}][${gridCols}] = {\n`;
        for (let r = 0; r < gridRows; r++) {
            code += '    {';
            for (let c = 0; c < gridCols; c++) {
                code += gridState[r][c];
                if (c < gridCols - 1) code += ',';
            }
            code += '}';
            if (r < gridRows - 1) code += ',';
            code += '\n';
        }
        code += `};\n\n`;
        code += `int get_grid_cell(int r, int c) { return _grid_data[r][c]; }\n`;
    }
    return code;
}

async function replayVizCommands(commands) {
    let sleepMs = 15; // default animation speed

    for (let i = 0; i < commands.length; i++) {
        if (executionStopped) break;

        const cmd = commands[i];
        const action = cmd[0];
        const raw1 = parseInt(cmd[1]);
        const raw2 = parseInt(cmd[2]);
        const [domR, domC] = fromCoord(raw1, raw2);

        switch (action) {
            case 'visit':
                globalThis._setCellViz(domR, domC, 'visited');
                break;
            case 'open':
                globalThis._setCellViz(domR, domC, 'open');
                break;
            case 'close':
                globalThis._setCellViz(domR, domC, 'closed');
                break;
            case 'path':
                globalThis._setCellViz(domR, domC, 'path');
                break;
            case 'sleep':
                sleepMs = raw1;
                await new Promise(r => setTimeout(r, sleepMs));
                break;
            case 'robot':
                showRobotAt(domR, domC);
                await new Promise(r => setTimeout(r, 60));
                break;
        }

        // Add a small delay for non-sleep viz commands to animate
        if (action !== 'sleep' && action !== 'robot') {
            // Batch: only delay every few frames for performance
            if (i % 3 === 0) {
                await new Promise(r => setTimeout(r, sleepMs));
            }
        }
    }
}

// ═══════════════════════════════════════════════════════
//  Execution Timer
// ═══════════════════════════════════════════════════════

function startExecutionTimer() {
    const timerEl = $('#execution-timer');
    timerEl.classList.remove('hidden');
    timerInterval = setInterval(() => {
        const elapsed = ((performance.now() - executionStartTime) / 1000).toFixed(1);
        timerEl.textContent = elapsed + 's';
    }, 100);
}

function stopExecutionTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
    const timerEl = $('#execution-timer');
    const elapsed = ((performance.now() - executionStartTime) / 1000).toFixed(2);
    timerEl.textContent = elapsed + 's';
}

// ═══════════════════════════════════════════════════════
//  UI State Updates
// ═══════════════════════════════════════════════════════

function updateUIForRunning() {
    const setDis = (sel, val) => { const el = $(sel); if (el) el.disabled = val; };
    setDis('#btn-run', true);
    setDis('#btn-stop', false);
    setDis('#btn-reset-viz', true);
    setDis('#btn-generate', true);
    setDis('#btn-clear-grid', true);
    setDis('#grid-size', true);
    setDis('#world-size', true);
    setDis('#btn-random-obstacles', true);
    setDis('#btn-clear-continuous', true);
    $$('.btn-tool').forEach(b => b.disabled = true);

    $('#grid-container')?.classList.add('running');
    $('#continuous-container')?.classList.add('running');
    setStatus('Running…', 'running');
}

function updateUIForStopped() {
    const setDis = (sel, val) => { const el = $(sel); if (el) el.disabled = val; };
    setDis('#btn-run', false);
    setDis('#btn-stop', true);
    setDis('#btn-reset-viz', false);
    setDis('#btn-generate', false);
    setDis('#btn-clear-grid', false);
    setDis('#grid-size', false);
    setDis('#world-size', false);
    setDis('#btn-random-obstacles', false);
    setDis('#btn-clear-continuous', false);
    $$('.btn-tool').forEach(b => b.disabled = false);

    $('#grid-container')?.classList.remove('running');
    $('#continuous-container')?.classList.remove('running');
    setStatusReady();
}

function setStatus(text, state) {
    $('#status-text').textContent = text;
    const dot = $('#status-dot');
    dot.classList.remove('running', 'error');
    if (state) dot.classList.add(state);
}

function setStatusReady() {
    const langName = currentLanguage === 'python' ? 'Python' : 'C++';
    setStatus(`${langName} Ready`, '');
}

// ═══════════════════════════════════════════════════════
//  Panel Resizer
// ═══════════════════════════════════════════════════════

function initResizer() {
    const resizer   = $('#panel-resizer');
    const editorPnl = $('#editor-panel');
    const main      = $('#main');
    let startX, startWidth;

    resizer.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        startX = e.clientX;
        startWidth = editorPnl.offsetWidth;
        resizer.classList.add('active');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        function onMove(e) {
            const dx = e.clientX - startX;
            const newWidth = Math.max(280, Math.min(startWidth + dx, main.offsetWidth - 360));
            editorPnl.style.width = newWidth + 'px';
            editor.resize();
            renderGrid();
            resizeContinuousCanvas();
        }

        function onUp() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            resizer.classList.remove('active');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        }

        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
    });
}

// ═══════════════════════════════════════════════════════
//  Coordinate Origin Management
// ═══════════════════════════════════════════════════════

function updateOriginButtonUI() {
    const btn = $('#btn-toggle-origin');
    const icon = $('#origin-icon');
    const label = $('#origin-label');
    const wrapper = $('#grid-wrapper');

    if (!btn) return;

    if (coordOrigin === 'bottom-left') {
        btn.classList.add('active');
        btn.title = "Origin (0,0) is at Bottom-Left (Cartesian). Click to toggle to Top-Left.";
        if (label) label.textContent = "(0,0) Bottom-Left";
        if (icon) {
            icon.innerHTML = '<path d="M4 4v16h16" /><circle cx="4" cy="20" r="2.5" fill="currentColor" />';
        }
        if (wrapper) {
            wrapper.classList.remove('origin-top-left');
            wrapper.classList.add('origin-bottom-left');
        }
    } else {
        btn.classList.remove('active');
        btn.title = "Origin (0,0) is at Top-Left (Matrix). Click to toggle to Bottom-Left.";
        if (label) label.textContent = "(0,0) Top-Left";
        if (icon) {
            icon.innerHTML = '<path d="M4 20V4h16" /><circle cx="4" cy="4" r="2.5" fill="currentColor" />';
        }
        if (wrapper) {
            wrapper.classList.remove('origin-bottom-left');
            wrapper.classList.add('origin-top-left');
        }
    }
}

function toggleCoordOrigin() {
    if (isRunning) return;

    coordOrigin = (coordOrigin === 'bottom-left') ? 'top-left' : 'bottom-left';
    localStorage.setItem('algocode-origin', coordOrigin);

    // Turn coordinates on if hidden so user sees the change immediately
    if (!coordsVisible) {
        coordsVisible = true;
        $('#btn-toggle-coords')?.classList.add('active');
    }

    // Flip default start and goal nodes if they were at canonical corner positions
    if (coordOrigin === 'bottom-left') {
        if (startNode[0] === 1 && startNode[1] === 1 &&
            goalNode[0] === gridRows - 2 && goalNode[1] === gridCols - 2) {
            startNode = [gridRows - 2, 1];
            goalNode  = [1, gridCols - 2];
        }
    } else {
        if (startNode[0] === gridRows - 2 && startNode[1] === 1 &&
            goalNode[0] === 1 && goalNode[1] === gridCols - 2) {
            startNode = [1, 1];
            goalNode  = [gridRows - 2, gridCols - 2];
        }
    }

    updateOriginButtonUI();
    renderGrid();
    appendToConsole(`Coordinate origin toggled to: ${coordOrigin === 'bottom-left' ? 'Bottom-Left (0,0) [Cartesian (x,y)]' : 'Top-Left (0,0) [Matrix (row,col)]'}`, 'info');
}

// ═══════════════════════════════════════════════════════
//  Event Listeners
// ═══════════════════════════════════════════════════════

function initEventListeners() {
    // ─── Buttons ───
    $('#btn-run').addEventListener('click', onRun);
    $('#btn-stop').addEventListener('click', onStop);
    $('#btn-reset-viz').addEventListener('click', () => {
        if (!isRunning) {
            clearVisualization();
            clearConsole();
            appendToConsole('Visualization reset. Maze preserved.', 'info');
        }
    });
    $('#btn-clear-console').addEventListener('click', clearConsole);
    $('#btn-generate').addEventListener('click', () => {
        if (!isRunning) generateMaze();
    });
    $('#btn-clear-grid').addEventListener('click', () => {
        if (!isRunning) {
            clearGrid();
            clearConsole();
            appendToConsole('Grid cleared.', 'info');
        }
    });

    // ─── File Actions ───
    $('#btn-new-file').addEventListener('click', () => createNewFile(false));
    $('#btn-open-file').addEventListener('click', openLocalFile);
    $('#btn-save-file').addEventListener('click', () => saveCurrentFile(false));
    $('#btn-save-as-file').addEventListener('click', () => saveCurrentFile(true));



    // ─── Coords Toggle ───
    $('#btn-toggle-coords')?.addEventListener('click', () => {
        coordsVisible = !coordsVisible;
        $('#btn-toggle-coords').classList.toggle('active', coordsVisible);
        renderGrid();
    });

    // ─── Origin Toggle ───
    $('#btn-toggle-origin')?.addEventListener('click', toggleCoordOrigin);

    // ─── Grid Size ───
    $('#grid-size')?.addEventListener('change', (e) => {
        if (!isRunning) {
            changeGridSize(parseInt(e.target.value));
        }
    });

    // ─── Mode Switch (Continuous / Grid) ───
    $$('#mode-switch .mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (!isRunning) setArenaMode(btn.dataset.mode);
        });
    });

    // ─── Continuous Controls ───
    $('#world-size')?.addEventListener('change', (e) => {
        if (isRunning) return;
        const nextSize = parseInt(e.target.value);
        const ratio = nextSize / worldWidth;
        worldWidth = nextSize;
        worldHeight = nextSize;
        cStart.x *= ratio; cStart.y *= ratio;
        cGoal.x *= ratio; cGoal.y *= ratio;
        cObstacles = cObstacles.map(ob => {
            if (ob.type === 'circle') return { ...ob, x: ob.x * ratio, y: ob.y * ratio, r: ob.r * ratio };
            if (ob.type === 'rect') return { ...ob, x: ob.x * ratio, y: ob.y * ratio, w: ob.w * ratio, h: ob.h * ratio };
            if (ob.type === 'stroke') return { ...ob, radius: ob.radius * ratio, points: ob.points.map(p => ({ x: p.x * ratio, y: p.y * ratio })) };
            return ob;
        });
        clearVisualization();
        renderContinuousCanvas();
    });

    $$('#continuous-toolbar .btn-tool').forEach(btn => {
        btn.addEventListener('click', () => {
            $$('#continuous-toolbar .btn-tool').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            cTool = btn.dataset.ctool;
        });
    });

    $('#btn-random-obstacles')?.addEventListener('click', () => {
        if (!isRunning) generateRandomContinuousObstacles(true);
    });

    $('#btn-clear-continuous')?.addEventListener('click', () => {
        if (!isRunning) {
            clearContinuousObstacles();
            appendToConsole('Obstacles cleared.', 'info');
        }
    });

    $('#btn-toggle-cgrid')?.addEventListener('click', () => {
        cShowGridlines = !cShowGridlines;
        $('#btn-toggle-cgrid').classList.toggle('active', cShowGridlines);
        renderContinuousCanvas();
    });

    // ─── Continuous Canvas Pointer Events ───
    const cCanvas = $('#continuous-canvas');
    if (cCanvas) {
        const getWorldPt = (e) => {
            const rect = cCanvas.getBoundingClientRect();
            const [wx, wy] = canvasToWorld(e.clientX - rect.left, e.clientY - rect.top, rect.width);
            return { x: wx, y: wy };
        };

        cCanvas.addEventListener('pointerdown', (e) => {
            if (isRunning) return;
            const pt = getWorldPt(e);
            cIsDrawing = true;
            cCanvas.setPointerCapture(e.pointerId);

            if (cTool === 'start') {
                cStart = pt;
                cIsDrawing = false;
                resetTelemetryPanel();
                renderContinuousCanvas();
            } else if (cTool === 'goal') {
                cGoal = pt;
                cIsDrawing = false;
                resetTelemetryPanel();
                renderContinuousCanvas();
            } else if (cTool === 'erase') {
                eraseObstacleAt(pt.x, pt.y);
            } else if (cTool === 'brush') {
                cActiveStroke = { type: 'stroke', points: [pt], radius: worldWidth * 0.022 };
                cObstacles.push(cActiveStroke);
                updateTelemetryCounts();
                renderContinuousCanvas();
            } else if (cTool === 'rect' || cTool === 'circle') {
                cDragStart = pt;
                cDragCurrent = pt;
            }
        });

        cCanvas.addEventListener('pointermove', (e) => {
            const pt = getWorldPt(e);
            const badge = $('#cursor-world-coords');
            if (badge) badge.textContent = `X: ${pt.x.toFixed(1)}, Y: ${pt.y.toFixed(1)}`;

            if (!cIsDrawing || isRunning) return;
            if (cTool === 'erase') {
                eraseObstacleAt(pt.x, pt.y);
            } else if (cTool === 'brush' && cActiveStroke) {
                const last = cActiveStroke.points[cActiveStroke.points.length - 1];
                if (Math.hypot(pt.x - last.x, pt.y - last.y) >= worldWidth * 0.02) {
                    cActiveStroke.points.push(pt);
                    scheduleContinuousRender();
                }
            } else if (cTool === 'rect' || cTool === 'circle') {
                cDragCurrent = pt;
                scheduleContinuousRender();
            }
        });

        const finishCanvasDrag = () => {
            if (!cIsDrawing) return;
            if (cTool === 'rect' && cDragStart && cDragCurrent) {
                const w = Math.abs(cDragCurrent.x - cDragStart.x);
                const h = Math.abs(cDragCurrent.y - cDragStart.y);
                if (w > 0.5 && h > 0.5) {
                    cObstacles.push({
                        type: 'rect',
                        x: Math.min(cDragStart.x, cDragCurrent.x),
                        y: Math.min(cDragStart.y, cDragCurrent.y),
                        w, h
                    });
                    updateTelemetryCounts();
                }
            } else if (cTool === 'circle' && cDragStart && cDragCurrent) {
                const r = Math.hypot(cDragCurrent.x - cDragStart.x, cDragCurrent.y - cDragStart.y);
                if (r > 0.5) {
                    cObstacles.push({ type: 'circle', x: cDragStart.x, y: cDragStart.y, r });
                    updateTelemetryCounts();
                }
            }
            cIsDrawing = false;
            cDragStart = null;
            cDragCurrent = null;
            cActiveStroke = null;
            renderContinuousCanvas();
        };

        cCanvas.addEventListener('pointerup', finishCanvasDrag);
        cCanvas.addEventListener('pointerleave', () => {
            const badge = $('#cursor-world-coords');
            if (badge) badge.textContent = 'X: --, Y: --';
        });
    }

    // ─── Grid Tool Selection ───
    $$('#grid-toolbar .btn-tool, #terrain-toolbar .btn-tool').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.disabled) return;
            $$('#grid-toolbar .btn-tool, #terrain-toolbar .btn-tool').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentTool = btn.dataset.tool;
        });
    });

    // ─── Grid Drawing ───
    const gridEl = $('#grid');

    gridEl.addEventListener('pointerdown', (e) => {
        if (isRunning) return;
        const pos = getCellFromEvent(e);
        if (!pos) return;
        isDrawing = true;
        handleCellInteraction(pos[0], pos[1]);
        gridEl.setPointerCapture(e.pointerId);
    });

    gridEl.addEventListener('pointermove', (e) => {
        if (!isDrawing || isRunning) return;
        const pos = getCellFromPointer(e);
        if (!pos) return;
        // For start/goal tools, only act once on initial click
        if (currentTool === 'wall' || currentTool === 'erase' || currentTool.startsWith('weight-')) {
            handleCellInteraction(pos[0], pos[1]);
        }
    });

    gridEl.addEventListener('pointerup', () => {
        isDrawing = false;
    });

    gridEl.addEventListener('pointerleave', () => {
        isDrawing = false;
    });

    // ─── Resizer ───
    initResizer();

    // ─── Figure Window Events ───
    initFigureWindowEvents();

    // ─── Window Resize ───
    let resizeTimeout;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => {
            editor.resize();
            renderGrid();
            resizeContinuousCanvas();
            renderPlotCanvas();
        }, 150);
    });
}

function getCellFromPointer(e) {
    const gridEl = $('#grid');
    const rect = gridEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;

    // Calculate cell size (including gap)
    const cellW = rect.width / gridCols;
    const cellH = rect.height / gridRows;
    const col = Math.floor(x / cellW);
    const row = Math.floor(y / cellH);

    if (row < 0 || row >= gridRows || col < 0 || col >= gridCols) return null;
    return [row, col];
}

// ═══════════════════════════════════════════════════════
//  Bootstrap
// ═══════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', init);
