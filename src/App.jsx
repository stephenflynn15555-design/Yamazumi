import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { AlertTriangle, Check, Copy, Download, Upload, Plus, Trash2, Lock, Unlock, Save, FolderOpen, GitCompare, X, Filter, Settings, User, Cpu, Users, Activity, TrendingUp, Zap, ChevronDown, ChevronRight, Edit2, LogOut } from "lucide-react";
import { supabase } from "./supabase";

// ============================================================
// YAMAZUMI CHART & LINE BALANCING TOOL
// ============================================================
// Formulas:
//   cycle_time(resource)  = sum(task.time for task in resource.tasks)
//   idle_time(resource)   = max(0, takt - cycle_time)
//   overload(resource)    = max(0, cycle_time - takt)
//   bottleneck            = resource with max cycle_time
//   line_balance_%        = sum(all task times) / (num_resources * max_cycle_time) * 100
//   total_work_content    = sum of all task durations
// ============================================================

// ---------- Color System (TimerPro-style saturated IE palette) ----------
const COLORS = {
  va: "#22c55e",       // value-add = bright green
  nva: "#dc2626",      // non value-add = red
  required: "#2563eb", // required NVA = blue
};

const CATEGORY_LABEL = { VA: "Value-Add", NVA: "Non Value-Add", Required: "Required NVA" };

// ---------- Seed Data ----------
const SEED_SCENARIO = () => ({
  id: "scn_" + Math.random().toString(36).slice(2, 9),
  name: "Baseline — Assembly Cell A",
  takt_seconds: 60,
  created_at: new Date().toISOString(),
  resources: [
    { id: "op1", name: "Operator 1", type: "operator" },
    { id: "op2", name: "Operator 2", type: "operator" },
    { id: "op3", name: "Operator 3", type: "operator" },
    { id: "m1",  name: "CNC Mill",   type: "machine"  },
    { id: "m2",  name: "Test Rig",   type: "machine"  },
  ],
  tasks: [
    { id: "t1",  name: "Load raw part",         time_seconds: 12, category: "Required", resource_type: "operator", assigned_resource: "op1", sequence: 1, fixed: false, precedence: [] },
    { id: "t2",  name: "Deburr edges",          time_seconds: 18, category: "VA",       resource_type: "operator", assigned_resource: "op1", sequence: 2, fixed: false, precedence: ["t1"] },
    { id: "t3",  name: "CNC machining cycle",   time_seconds: 55, category: "VA",       resource_type: "machine",  assigned_resource: "m1",  sequence: 3, fixed: true,  precedence: ["t1"] },
    { id: "t4",  name: "Visual inspection",     time_seconds: 8,  category: "Required", resource_type: "operator", assigned_resource: "op2", sequence: 4, fixed: false, precedence: ["t3"] },
    { id: "t5",  name: "Walk to bin",           time_seconds: 6,  category: "NVA",      resource_type: "operator", assigned_resource: "op2", sequence: 5, fixed: false, precedence: [] },
    { id: "t6",  name: "Apply label",           time_seconds: 10, category: "VA",       resource_type: "operator", assigned_resource: "op2", sequence: 6, fixed: false, precedence: ["t4"] },
    { id: "t7",  name: "Pressure test",         time_seconds: 48, category: "Required", resource_type: "machine",  assigned_resource: "m2",  sequence: 7, fixed: true,  precedence: ["t6"] },
    { id: "t8",  name: "Package & seal",        time_seconds: 22, category: "VA",       resource_type: "operator", assigned_resource: "op3", sequence: 8, fixed: false, precedence: ["t7"] },
    { id: "t9",  name: "Wait for conveyor",     time_seconds: 5,  category: "NVA",      resource_type: "operator", assigned_resource: "op3", sequence: 9, fixed: false, precedence: [] },
    { id: "t10", name: "Palletize",             time_seconds: 15, category: "Required", resource_type: "operator", assigned_resource: "op3", sequence: 10, fixed: false, precedence: ["t8"] },
    { id: "t11", name: "Move to shipping",      time_seconds: 9,  category: "NVA",      resource_type: "shared",   assigned_resource: "op3", sequence: 11, fixed: false, precedence: ["t10"] },
  ],
});

// ============================================================
// PURE LOGIC — metrics + validation
// ============================================================

function computeMetrics(scenario) {
  const { resources, tasks, takt_seconds } = scenario;
  const perResource = resources.map(r => {
    const assigned = tasks.filter(t => t.assigned_resource === r.id).sort((a,b) => a.sequence - b.sequence);
    const cycle = assigned.reduce((s, t) => s + t.time_seconds, 0);
    return {
      resource: r,
      tasks: assigned,
      cycle_time: cycle,
      idle_time: Math.max(0, takt_seconds - cycle),
      overload: Math.max(0, cycle - takt_seconds),
      utilization: takt_seconds > 0 ? (cycle / takt_seconds) * 100 : 0,
    };
  });

  const total_work_content = tasks.reduce((s,t)=> s + t.time_seconds, 0);
  const max_cycle = perResource.reduce((m, r) => Math.max(m, r.cycle_time), 0);
  const bottleneck = perResource.find(r => r.cycle_time === max_cycle && max_cycle > 0) || null;
  const num_resources = resources.length;
  const line_balance = (num_resources > 0 && max_cycle > 0)
    ? (total_work_content / (num_resources * max_cycle)) * 100
    : 0;

  const overloaded = perResource.filter(r => r.overload > 0);

  const va   = tasks.filter(t => t.category === "VA").reduce((s,t)=>s+t.time_seconds, 0);
  const nva  = tasks.filter(t => t.category === "NVA").reduce((s,t)=>s+t.time_seconds, 0);
  const req  = tasks.filter(t => t.category === "Required").reduce((s,t)=>s+t.time_seconds, 0);

  return {
    perResource, total_work_content, max_cycle, bottleneck,
    line_balance, overloaded, num_resources,
    va_seconds: va, nva_seconds: nva, required_seconds: req,
  };
}

// Validate whole scenario — returns array of warning objects
function validateScenario(scenario) {
  const warnings = [];
  const { resources, tasks, takt_seconds } = scenario;
  const resById = Object.fromEntries(resources.map(r => [r.id, r]));
  const taskById = Object.fromEntries(tasks.map(t => [t.id, t]));

  for (const t of tasks) {
    const res = resById[t.assigned_resource];
    if (!res) {
      warnings.push({ level: "error", task_id: t.id, msg: `Task "${t.name}" assigned to missing resource` });
      continue;
    }
    // resource_type validation
    if (t.resource_type === "operator" && res.type !== "operator") {
      warnings.push({ level: "error", task_id: t.id, msg: `"${t.name}" is operator-only but assigned to ${res.type} "${res.name}"` });
    }
    if (t.resource_type === "machine" && res.type !== "machine") {
      warnings.push({ level: "error", task_id: t.id, msg: `"${t.name}" is machine-only but assigned to ${res.type} "${res.name}"` });
    }
    // precedence
    for (const pid of t.precedence) {
      const pre = taskById[pid];
      if (!pre) {
        warnings.push({ level: "warn", task_id: t.id, msg: `"${t.name}" depends on missing task ${pid}` });
        continue;
      }
      if (pre.sequence >= t.sequence) {
        warnings.push({ level: "warn", task_id: t.id, msg: `Precedence violated: "${t.name}" runs before/at same time as prerequisite "${pre.name}"` });
      }
    }
  }
  // Overload warnings
  const metrics = computeMetrics(scenario);
  for (const r of metrics.overloaded) {
    warnings.push({ level: "warn", task_id: null, msg: `${r.resource.name} is over takt by ${r.overload.toFixed(1)}s` });
  }
  return warnings;
}

// Validate a proposed move BEFORE applying it
function validateMove(scenario, taskId, newResourceId) {
  const task = scenario.tasks.find(t => t.id === taskId);
  const res = scenario.resources.find(r => r.id === newResourceId);
  if (!task || !res) return { ok: false, reason: "Task or resource not found" };
  if (task.fixed) return { ok: false, reason: `"${task.name}" is locked. Unlock it first.` };
  if (task.resource_type === "operator" && res.type !== "operator") {
    return { ok: false, reason: `Operator-only task cannot be assigned to a machine.` };
  }
  if (task.resource_type === "machine" && res.type !== "machine") {
    return { ok: false, reason: `Machine-only task cannot be assigned to an operator.` };
  }
  return { ok: true };
}

// ============================================================
// STORAGE (window.storage persistent KV)
// ============================================================

const STORAGE_INDEX_KEY = "yamazumi:index";

async function storageGet(key) {
  try {
    const r = await window.storage.get(key);
    return r ? JSON.parse(r.value) : null;
  } catch { return null; }
}
async function storageSet(key, value) {
  try { await window.storage.set(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
async function storageDelete(key) {
  try { await window.storage.delete(key); return true; } catch { return false; }
}

async function loadIndex() {
  return (await storageGet(STORAGE_INDEX_KEY)) || [];
}
async function saveScenarioToStorage(scenario) {
  await storageSet("yamazumi:scn:" + scenario.id, scenario);
  const idx = await loadIndex();
  const entry = { id: scenario.id, name: scenario.name, updated_at: new Date().toISOString() };
  const filtered = idx.filter(e => e.id !== scenario.id);
  filtered.push(entry);
  await storageSet(STORAGE_INDEX_KEY, filtered);
}
async function loadScenarioFromStorage(id) {
  return await storageGet("yamazumi:scn:" + id);
}
async function deleteScenarioFromStorage(id) {
  await storageDelete("yamazumi:scn:" + id);
  const idx = await loadIndex();
  await storageSet(STORAGE_INDEX_KEY, idx.filter(e => e.id !== id));
}

// ============================================================
// UI HELPERS
// ============================================================

const cn = (...xs) => xs.filter(Boolean).join(" ");

function Badge({ children, color = "slate", className = "" }) {
  const map = {
    slate: "bg-slate-800 text-slate-300 border-slate-700",
    green: "bg-emerald-950 text-emerald-300 border-emerald-800",
    red:   "bg-red-950 text-red-300 border-red-800",
    amber: "bg-amber-950 text-amber-300 border-amber-800",
    blue:  "bg-blue-950 text-blue-300 border-blue-800",
  };
  return <span className={cn("inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono tracking-wider uppercase border rounded", map[color], className)}>{children}</span>;
}

function IconBtn({ children, onClick, title, className = "", disabled }) {
  return (
    <button
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={cn(
        "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium",
        "border border-slate-700 bg-slate-900 text-slate-200 rounded",
        "hover:bg-slate-800 hover:border-slate-600 transition-colors",
        "disabled:opacity-40 disabled:cursor-not-allowed",
        className
      )}
    >
      {children}
    </button>
  );
}

// ============================================================
// MAIN APP
// ============================================================

export default function App({ session }) {
  const [scenario, setScenario] = useState(SEED_SCENARIO);
  const [savedScenarios, setSavedScenarios] = useState([]); // {id,name,updated_at}
  const [selectedTaskId, setSelectedTaskId] = useState(null);
  const [filter, setFilter] = useState({ category: "all", resource_type: "all", search: "" });
  const [dragState, setDragState] = useState(null); // { taskId, originalResource }
  const [toast, setToast] = useState(null);
  const [showLoad, setShowLoad] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [compareWithId, setCompareWithId] = useState(null);
  const [compareScenario, setCompareScenario] = useState(null);
  const [editingTask, setEditingTask] = useState(null);
  const [collapsedPanels, setCollapsedPanels] = useState({});

  const metrics = useMemo(() => computeMetrics(scenario), [scenario]);
  const warnings = useMemo(() => validateScenario(scenario), [scenario]);
  const compareMetrics = useMemo(() => compareScenario ? computeMetrics(compareScenario) : null, [compareScenario]);

  // Load saved list on mount
  useEffect(() => {
    (async () => {
      const idx = await loadIndex();
      setSavedScenarios(idx);
    })();
  }, []);

  const showToast = (msg, level = "info") => {
    setToast({ msg, level, id: Date.now() });
    setTimeout(() => setToast(t => (t && Date.now() - t.id > 2900) ? null : t), 3000);
  };

  // ---------- Scenario mutation helpers ----------
  const updateScenario = useCallback((updater) => {
    setScenario(prev => typeof updater === "function" ? updater(prev) : updater);
  }, []);

  const moveTask = (taskId, newResourceId, newSequence = null) => {
    const check = validateMove(scenario, taskId, newResourceId);
    if (!check.ok) {
      showToast(check.reason, "error");
      return false;
    }
    updateScenario(prev => {
      const tasks = prev.tasks.map(t => t.id === taskId ? { ...t, assigned_resource: newResourceId } : t);
      // renumber sequences within each resource while keeping global order
      // Simple approach: keep global sequence but optionally set new one
      if (newSequence !== null) {
        const target = tasks.find(t => t.id === taskId);
        target.sequence = newSequence;
      }
      return { ...prev, tasks };
    });
    return true;
  };

  const reorderWithinResource = (taskId, beforeTaskId) => {
    updateScenario(prev => {
      const tasks = [...prev.tasks];
      const task = tasks.find(t => t.id === taskId);
      if (!task) return prev;
      if (task.fixed) { showToast(`"${task.name}" is locked`, "error"); return prev; }
      const resourceTasks = tasks.filter(t => t.assigned_resource === task.assigned_resource).sort((a,b)=>a.sequence-b.sequence);
      const others = resourceTasks.filter(t => t.id !== taskId);
      const targetIdx = beforeTaskId ? others.findIndex(t => t.id === beforeTaskId) : others.length;
      const newOrder = [...others.slice(0, targetIdx), task, ...others.slice(targetIdx)];
      // Renumber sequences for this resource's tasks preserving original spacing among them
      const origSeqs = resourceTasks.map(t => t.sequence).sort((a,b)=>a-b);
      newOrder.forEach((t, i) => { t.sequence = origSeqs[i]; });
      return { ...prev, tasks };
    });
  };

  const toggleLock = (taskId) => {
    updateScenario(prev => ({
      ...prev,
      tasks: prev.tasks.map(t => t.id === taskId ? { ...t, fixed: !t.fixed } : t)
    }));
  };

  const updateTask = (taskId, patch) => {
    updateScenario(prev => ({
      ...prev,
      tasks: prev.tasks.map(t => t.id === taskId ? { ...t, ...patch } : t)
    }));
  };

  const deleteTask = (taskId) => {
    updateScenario(prev => ({
      ...prev,
      tasks: prev.tasks
        .filter(t => t.id !== taskId)
        .map(t => ({ ...t, precedence: t.precedence.filter(p => p !== taskId) }))
    }));
    if (selectedTaskId === taskId) setSelectedTaskId(null);
  };

  const addTask = () => {
    const id = "t" + Math.random().toString(36).slice(2, 7);
    const maxSeq = Math.max(0, ...scenario.tasks.map(t => t.sequence));
    const defaultResource = scenario.resources[0];
    const newTask = {
      id, name: "New Task",
      time_seconds: 10, category: "VA",
      resource_type: defaultResource.type,
      assigned_resource: defaultResource.id,
      sequence: maxSeq + 1,
      fixed: false, precedence: []
    };
    updateScenario(prev => ({ ...prev, tasks: [...prev.tasks, newTask] }));
    setSelectedTaskId(id);
    setEditingTask(id);
  };

  const addResource = (type) => {
    const id = type.slice(0,2) + Math.random().toString(36).slice(2,5);
    const existing = scenario.resources.filter(r => r.type === type).length;
    const name = type === "operator" ? `Operator ${existing + 1}` : `Machine ${existing + 1}`;
    updateScenario(prev => ({ ...prev, resources: [...prev.resources, { id, name, type }] }));
  };

  const renameResource = (id, name) => {
    updateScenario(prev => ({
      ...prev,
      resources: prev.resources.map(r => r.id === id ? { ...r, name } : r)
    }));
  };

  const deleteResource = (id) => {
    const assigned = scenario.tasks.filter(t => t.assigned_resource === id);
    if (assigned.length > 0) {
      showToast(`Cannot delete: ${assigned.length} task(s) still assigned`, "error");
      return;
    }
    updateScenario(prev => ({ ...prev, resources: prev.resources.filter(r => r.id !== id) }));
  };

  // ---------- Scenario IO ----------
  const doSave = async () => {
    const scn = { ...scenario, updated_at: new Date().toISOString() };
    await saveScenarioToStorage(scn);
    const idx = await loadIndex();
    setSavedScenarios(idx);
    showToast("Scenario saved", "success");
  };

  const doLoad = async (id) => {
    const s = await loadScenarioFromStorage(id);
    if (s) {
      setScenario(s);
      setShowLoad(false);
      showToast("Scenario loaded", "success");
    }
  };

  const doDelete = async (id) => {
    await deleteScenarioFromStorage(id);
    const idx = await loadIndex();
    setSavedScenarios(idx);
  };

  const doClone = () => {
    const clone = {
      ...JSON.parse(JSON.stringify(scenario)),
      id: "scn_" + Math.random().toString(36).slice(2, 9),
      name: scenario.name + " (copy)",
      created_at: new Date().toISOString(),
    };
    setScenario(clone);
    showToast("Scenario cloned", "success");
  };

  const doNew = () => {
    setScenario(SEED_SCENARIO());
    showToast("New scenario created", "success");
  };

  const doExport = () => {
    const blob = new Blob([JSON.stringify(scenario, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = scenario.name.replace(/[^a-z0-9]/gi, "_") + ".json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const doImport = (evt) => {
    const file = evt.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const obj = JSON.parse(e.target.result);
        if (obj && obj.tasks && obj.resources) {
          setScenario(obj);
          showToast("Scenario imported", "success");
        } else showToast("Invalid file format", "error");
      } catch { showToast("Failed to parse file", "error"); }
    };
    reader.readAsText(file);
    evt.target.value = "";
  };

  const openCompare = async (id) => {
    const s = await loadScenarioFromStorage(id);
    if (s) {
      setCompareScenario(s);
      setCompareWithId(id);
      setShowCompare(true);
    }
  };

  // ---------- Filter tasks in left panel ----------
  const filteredTasks = useMemo(() => {
    return scenario.tasks.filter(t => {
      if (filter.category !== "all" && t.category !== filter.category) return false;
      if (filter.resource_type !== "all" && t.resource_type !== filter.resource_type) return false;
      if (filter.search && !t.name.toLowerCase().includes(filter.search.toLowerCase())) return false;
      return true;
    }).sort((a,b)=> a.sequence - b.sequence);
  }, [scenario.tasks, filter]);

  const selectedTask = scenario.tasks.find(t => t.id === selectedTaskId);

  // ============================================================
  // RENDER
  // ============================================================
  return (
    <div className="h-screen w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden" style={{ fontFamily: "'IBM Plex Sans', -apple-system, sans-serif" }}>

      {/* Injected stylesheet for fonts + subtle details */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap');
        * { box-sizing: border-box; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: #0f172a; }
        ::-webkit-scrollbar-thumb { background: #334155; border-radius: 4px; }
        ::-webkit-scrollbar-thumb:hover { background: #475569; }
        .mono { font-family: 'IBM Plex Mono', monospace; }
        .grid-bg {
          background-image:
            linear-gradient(rgba(148,163,184,0.04) 1px, transparent 1px),
            linear-gradient(90deg, rgba(148,163,184,0.04) 1px, transparent 1px);
          background-size: 20px 20px;
        }
        @keyframes pulse-red { 0%,100% { box-shadow: 0 0 0 0 rgba(239,68,68,0.5); } 50% { box-shadow: 0 0 0 4px rgba(239,68,68,0); } }
        .pulse-red { animation: pulse-red 2s infinite; }
        .task-block { transition: transform 0.08s ease, box-shadow 0.08s ease, opacity 0.15s; }
        .task-block:hover { transform: translateX(2px); filter: brightness(1.1); }
        .task-block.dragging { opacity: 0.3; }
        .drop-indicator { background: linear-gradient(90deg, transparent, rgba(59,130,246,0.4), transparent); height: 2px; }
      `}</style>

      {/* ================ TOP BAR ================ */}
      <header className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 bg-slate-900/50 backdrop-blur-sm flex-shrink-0">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 bg-gradient-to-br from-emerald-400 to-emerald-600 rounded-sm flex items-center justify-center">
              <Activity className="w-3.5 h-3.5 text-slate-950" strokeWidth={2.5}/>
            </div>
            <div>
              <div className="text-[10px] mono tracking-[0.2em] text-slate-500 uppercase leading-none">Yamazumi</div>
              <div className="text-xs font-semibold text-slate-200 leading-tight">Line Balancing Tool</div>
            </div>
          </div>

          <div className="h-6 w-px bg-slate-800" />

          <input
            type="text"
            value={scenario.name}
            onChange={e => updateScenario(prev => ({ ...prev, name: e.target.value }))}
            className="bg-transparent text-sm font-medium text-slate-100 border-b border-transparent hover:border-slate-700 focus:border-emerald-500 focus:outline-none px-1 py-0.5 min-w-[240px]"
          />
        </div>

        <div className="flex items-center gap-2">
          {/* Takt input */}
          <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-900 border border-slate-700 rounded">
            <label className="text-[10px] mono uppercase tracking-wider text-slate-500">Takt</label>
            <input
              type="number"
              value={scenario.takt_seconds}
              min={1}
              onChange={e => updateScenario(prev => ({ ...prev, takt_seconds: Math.max(1, parseFloat(e.target.value) || 1) }))}
              className="w-16 bg-transparent text-sm mono font-semibold text-emerald-400 text-right focus:outline-none"
            />
            <span className="text-[10px] mono text-slate-600">sec</span>
          </div>

          <div className="h-6 w-px bg-slate-800" />

          <IconBtn onClick={doNew} title="New scenario"><Plus className="w-3.5 h-3.5"/>New</IconBtn>
          <IconBtn onClick={doClone} title="Clone scenario"><Copy className="w-3.5 h-3.5"/>Clone</IconBtn>
          <IconBtn onClick={doSave} title="Save scenario"><Save className="w-3.5 h-3.5"/>Save</IconBtn>
          <IconBtn onClick={() => setShowLoad(true)} title="Load scenario"><FolderOpen className="w-3.5 h-3.5"/>Load</IconBtn>
          <IconBtn onClick={doExport} title="Export as JSON"><Download className="w-3.5 h-3.5"/></IconBtn>
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-700 bg-slate-900 text-slate-200 rounded hover:bg-slate-800 cursor-pointer">
            <Upload className="w-3.5 h-3.5"/>
            <input type="file" accept=".json" onChange={doImport} className="hidden"/>
          </label>

          {session && (
            <>
              <div className="h-6 w-px bg-slate-800" />
              <div className="flex items-center gap-2 px-2 py-1 text-[11px] text-slate-400 mono max-w-[180px]">
                <User className="w-3 h-3 flex-shrink-0"/>
                <span className="truncate">{session.user?.email || session.user?.user_metadata?.user_name || "user"}</span>
              </div>
              <IconBtn onClick={() => supabase.auth.signOut()} title="Sign out">
                <LogOut className="w-3.5 h-3.5"/>
              </IconBtn>
            </>
          )}
        </div>
      </header>

      {/* ================ MAIN LAYOUT ================ */}
      <div className="flex flex-1 min-h-0">

        {/* ---------------- LEFT PANEL ---------------- */}
        <aside className="w-72 border-r border-slate-800 bg-slate-900/30 flex flex-col flex-shrink-0">
          <div className="px-3 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-slate-500"/>
              <span className="text-[10px] mono uppercase tracking-wider text-slate-400">Tasks ({filteredTasks.length}/{scenario.tasks.length})</span>
            </div>
            <IconBtn onClick={addTask} title="Add task" className="!py-1 !px-1.5"><Plus className="w-3 h-3"/></IconBtn>
          </div>

          <div className="p-2.5 border-b border-slate-800 space-y-2">
            <input
              type="text"
              placeholder="Search tasks..."
              value={filter.search}
              onChange={e => setFilter(f => ({ ...f, search: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={filter.category}
                onChange={e => setFilter(f => ({...f, category: e.target.value}))}
                className="bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-[11px] text-slate-300 focus:outline-none focus:border-emerald-500"
              >
                <option value="all">All categories</option>
                <option value="VA">VA</option>
                <option value="NVA">NVA</option>
                <option value="Required">Required</option>
              </select>
              <select
                value={filter.resource_type}
                onChange={e => setFilter(f => ({...f, resource_type: e.target.value}))}
                className="bg-slate-950 border border-slate-700 rounded px-1.5 py-1 text-[11px] text-slate-300 focus:outline-none focus:border-emerald-500"
              >
                <option value="all">All resource types</option>
                <option value="operator">Operator</option>
                <option value="machine">Machine</option>
                <option value="shared">Shared</option>
              </select>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {filteredTasks.map(t => {
              const isSelected = t.id === selectedTaskId;
              const color = COLORS[t.category === "VA" ? "va" : t.category === "NVA" ? "nva" : "required"];
              const warnings_for_task = warnings.filter(w => w.task_id === t.id);
              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTaskId(t.id)}
                  draggable={!t.fixed}
                  onDragStart={e => {
                    if (t.fixed) { e.preventDefault(); return; }
                    setDragState({ taskId: t.id, originalResource: t.assigned_resource, source: "list" });
                    e.dataTransfer.setData("text/plain", t.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDragState(null)}
                  className={cn(
                    "px-3 py-2 border-b border-slate-800/50 cursor-pointer transition-colors",
                    "hover:bg-slate-800/40",
                    isSelected && "bg-slate-800 border-l-2 border-l-emerald-500",
                    t.fixed && "opacity-90"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <div className="w-1 rounded-sm flex-shrink-0 self-stretch mt-0.5" style={{ background: color, minHeight: "100%" }}/>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs mono text-slate-500">{t.id}</span>
                        {t.fixed && <Lock className="w-2.5 h-2.5 text-amber-400"/>}
                        {warnings_for_task.length > 0 && <AlertTriangle className="w-3 h-3 text-red-400"/>}
                      </div>
                      <div className="text-sm text-slate-200 font-medium truncate">{t.name}</div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[11px] mono text-slate-400">{t.time_seconds}s</span>
                        <span className="text-[10px] text-slate-500 capitalize">{t.resource_type}</span>
                        <span className="text-[10px] text-slate-600">→ {scenario.resources.find(r=>r.id===t.assigned_resource)?.name || "?"}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {filteredTasks.length === 0 && (
              <div className="px-3 py-6 text-center text-xs text-slate-500">No tasks match filters</div>
            )}
          </div>

          <div className="p-2.5 border-t border-slate-800">
            <div className="grid grid-cols-2 gap-1.5">
              <IconBtn onClick={() => addResource("operator")} className="justify-center"><User className="w-3 h-3"/>Operator</IconBtn>
              <IconBtn onClick={() => addResource("machine")} className="justify-center"><Cpu className="w-3 h-3"/>Machine</IconBtn>
            </div>
          </div>
        </aside>

        {/* ---------------- CENTER: CHART ---------------- */}
        <main className="flex-1 flex flex-col min-w-0 bg-slate-900">
          <div className="flex items-center justify-between px-4 py-2 border-b border-slate-800 bg-slate-900/20">
            <div className="flex items-center gap-3">
              <span className="text-[10px] mono uppercase tracking-wider text-slate-400">Yamazumi Chart</span>
              <div className="flex items-center gap-3 text-[10px] mono">
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 border border-black" style={{background: COLORS.va}}/>VA</span>
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 border border-black" style={{background: COLORS.required}}/>Required</span>
                <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 border border-black" style={{background: COLORS.nva}}/>NVA</span>
              </div>
            </div>
            <div className="text-[10px] mono text-slate-500">
              Drag tasks between resources · Click to inspect
            </div>
          </div>

          <div className="flex-1 overflow-auto p-4" style={{ background: "#334155" }}>
            <div className="bg-white border border-slate-400 shadow-xl" style={{ minHeight: "calc(100% - 0px)" }}>
              <YamazumiChart
                scenario={scenario}
                metrics={metrics}
                selectedTaskId={selectedTaskId}
                setSelectedTaskId={setSelectedTaskId}
                moveTask={moveTask}
                reorderWithinResource={reorderWithinResource}
                toggleLock={toggleLock}
                dragState={dragState}
                setDragState={setDragState}
                renameResource={renameResource}
                deleteResource={deleteResource}
              />
            </div>
          </div>
        </main>

        {/* ---------------- RIGHT PANEL ---------------- */}
        <aside className="w-80 border-l border-slate-800 bg-slate-900/30 flex flex-col flex-shrink-0 overflow-y-auto">
          <MetricsPanel metrics={metrics} scenario={scenario} />
          <WarningsPanel warnings={warnings} setSelectedTaskId={setSelectedTaskId} />
          {selectedTask ? (
            <TaskDetailPanel
              task={selectedTask}
              scenario={scenario}
              updateTask={updateTask}
              deleteTask={deleteTask}
              toggleLock={toggleLock}
              editing={editingTask === selectedTask.id}
              setEditing={(v) => setEditingTask(v ? selectedTask.id : null)}
            />
          ) : (
            <div className="p-4 border-t border-slate-800">
              <div className="text-[10px] mono uppercase tracking-wider text-slate-500 mb-2">Task Details</div>
              <div className="text-xs text-slate-600">Select a task to view details</div>
            </div>
          )}
          <div className="p-3 border-t border-slate-800">
            <IconBtn onClick={() => setShowCompare(true)} className="w-full justify-center">
              <GitCompare className="w-3.5 h-3.5"/>Compare with another scenario
            </IconBtn>
          </div>
        </aside>
      </div>

      {/* ================ MODALS ================ */}
      {showLoad && (
        <LoadModal
          scenarios={savedScenarios}
          onLoad={doLoad}
          onDelete={doDelete}
          onClose={() => setShowLoad(false)}
        />
      )}

      {showCompare && (
        <CompareModal
          current={scenario}
          currentMetrics={metrics}
          scenarios={savedScenarios}
          selectedId={compareWithId}
          onSelect={openCompare}
          compareScenario={compareScenario}
          compareMetrics={compareMetrics}
          onClose={() => { setShowCompare(false); setCompareScenario(null); setCompareWithId(null); }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div className={cn(
          "fixed bottom-4 left-1/2 -translate-x-1/2 px-4 py-2 rounded shadow-2xl border text-sm mono z-50",
          toast.level === "error" ? "bg-red-950 border-red-700 text-red-200"
            : toast.level === "success" ? "bg-emerald-950 border-emerald-700 text-emerald-200"
            : "bg-slate-900 border-slate-700 text-slate-200"
        )}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

// ============================================================
// YAMAZUMI CHART COMPONENT
// ============================================================

function YamazumiChart({ scenario, metrics, selectedTaskId, setSelectedTaskId, moveTask, reorderWithinResource, toggleLock, dragState, setDragState, renameResource, deleteResource }) {
  const { takt_seconds, resources } = scenario;
  const { perResource, max_cycle, bottleneck } = metrics;

  // Dimensions (TimerPro-style: taller, wider bars, dense)
  const chartHeight = 500;
  const scaleMax = Math.max(takt_seconds * 1.15, max_cycle * 1.1, 10);
  const pxPerSec = chartHeight / scaleMax;
  const barWidth = 110;
  const gap = 2;                  // TimerPro bars almost touch
  const leftAxisWidth = 54;
  const bottomLabelHeight = 110;
  const topPad = 20;
  const rightPad = 20;

  // Gridlines: one per 5s if scale is small, else nice round intervals
  const niceStep = (scaleMax) => {
    const target = scaleMax / 12;
    const candidates = [1,2,5,10,15,20,30,60,120,300];
    return candidates.find(c => c >= target) || 300;
  };
  const stepSec = niceStep(scaleMax);
  const numSteps = Math.ceil(scaleMax / stepSec);

  const plotWidth = resources.length * (barWidth + gap) + 20;

  return (
    <div className="relative" style={{ fontFamily: "'IBM Plex Sans', sans-serif" }}>
      <svg
        width={leftAxisWidth + plotWidth + rightPad}
        height={topPad + chartHeight + bottomLabelHeight}
        style={{ display: "block" }}
      >
        {/* White plot background */}
        <rect x={leftAxisWidth} y={topPad} width={plotWidth} height={chartHeight} fill="#ffffff" stroke="#9ca3af" strokeWidth="1"/>

        {/* Horizontal gridlines across full plot */}
        {Array.from({ length: numSteps + 1 }).map((_, i) => {
          const seconds = i * stepSec;
          const y = topPad + chartHeight - seconds * pxPerSec;
          if (y < topPad) return null;
          return (
            <g key={i}>
              <line
                x1={leftAxisWidth}
                x2={leftAxisWidth + plotWidth}
                y1={y}
                y2={y}
                stroke="#d1d5db"
                strokeWidth="1"
                strokeDasharray={i === 0 ? "none" : "2 3"}
              />
              <text
                x={leftAxisWidth - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#475569"
                fontFamily="'IBM Plex Mono', monospace"
              >
                {seconds}
              </text>
            </g>
          );
        })}

        {/* Y-axis label */}
        <text
          x={14}
          y={topPad + chartHeight / 2}
          textAnchor="middle"
          fontSize="10"
          fill="#334155"
          fontFamily="'IBM Plex Mono', monospace"
          transform={`rotate(-90, 14, ${topPad + chartHeight / 2})`}
          letterSpacing="2"
        >
          TIME (SECONDS)
        </text>

        {/* Takt line — heavy red horizontal, like TimerPro */}
        {(() => {
          const y = topPad + chartHeight - takt_seconds * pxPerSec;
          if (y < topPad || y > topPad + chartHeight) return null;
          return (
            <g>
              <line
                x1={leftAxisWidth}
                x2={leftAxisWidth + plotWidth}
                y1={y}
                y2={y}
                stroke="#dc2626"
                strokeWidth="2"
              />
              <rect x={leftAxisWidth + plotWidth - 70} y={y - 16} width={68} height={14} fill="#dc2626"/>
              <text x={leftAxisWidth + plotWidth - 36} y={y - 5} textAnchor="middle" fontSize="10" fill="#ffffff" fontFamily="'IBM Plex Mono', monospace" fontWeight="700">TAKT {takt_seconds}s</text>
            </g>
          );
        })()}
      </svg>

      {/* Foreground: interactive bars absolutely positioned over svg */}
      <div
        className="absolute"
        style={{
          left: leftAxisWidth,
          top: topPad,
          width: plotWidth,
          height: chartHeight + bottomLabelHeight,
        }}
      >
        {/* Bars container */}
        <div className="flex items-end" style={{ height: chartHeight, gap: gap + "px", paddingLeft: 10 }}>
          {perResource.map((rdata, rIdx) => {
            const { resource, tasks, cycle_time, idle_time, overload, utilization } = rdata;
            const isBottleneck = bottleneck && bottleneck.resource.id === resource.id && cycle_time > 0;
            const isOverload = overload > 0;
            const isDropTarget = dragState && dragState.originalResource !== resource.id;

            return (
              <div
                key={resource.id}
                className="relative flex flex-col-reverse"
                style={{
                  width: barWidth,
                  height: chartHeight,
                }}
                onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
                onDrop={e => {
                  e.preventDefault();
                  const taskId = e.dataTransfer.getData("text/plain");
                  if (!taskId) return;
                  const task = scenario.tasks.find(t => t.id === taskId);
                  if (!task) return;
                  if (task.assigned_resource !== resource.id) {
                    moveTask(taskId, resource.id);
                  }
                  setDragState(null);
                }}
              >
                {/* Drop-target highlight */}
                {isDropTarget && (
                  <div
                    className="absolute inset-0 pointer-events-none border-2 border-dashed border-blue-500"
                    style={{ background: "rgba(59,130,246,0.08)", zIndex: 1 }}
                  />
                )}

                {/* Task blocks, stacked bottom-up */}
                {tasks.map((task, tIdx) => {
                  const color = COLORS[task.category === "VA" ? "va" : task.category === "NVA" ? "nva" : "required"];
                  const h = task.time_seconds * pxPerSec;
                  const isSelected = task.id === selectedTaskId;
                  const isDragged = dragState?.taskId === task.id;
                  // Is this block crossing the takt line?
                  const totalBelow = tasks.slice(0, tIdx).reduce((s,t) => s + t.time_seconds, 0);
                  const topOfBlock = totalBelow + task.time_seconds;
                  const crossesTakt = topOfBlock > takt_seconds && totalBelow < takt_seconds;
                  const aboveTakt = totalBelow >= takt_seconds;

                  return (
                    <div
                      key={task.id}
                      className={cn(
                        "task-block relative flex items-center justify-center cursor-grab active:cursor-grabbing select-none",
                        isSelected && "outline outline-2 outline-amber-400 outline-offset-[-2px] z-20",
                        isDragged && "dragging"
                      )}
                      style={{
                        height: h,
                        minHeight: 2,
                        background: color,
                        border: "1px solid #000",
                        borderTop: tIdx === tasks.length - 1 ? "1px solid #000" : "1px solid #000",
                        opacity: aboveTakt ? 0.92 : 1,
                        zIndex: isSelected ? 20 : 2,
                      }}
                      draggable={!task.fixed}
                      onClick={e => { e.stopPropagation(); setSelectedTaskId(task.id); }}
                      onDragStart={e => {
                        if (task.fixed) { e.preventDefault(); return; }
                        setDragState({ taskId: task.id, originalResource: task.assigned_resource, source: "chart" });
                        e.dataTransfer.setData("text/plain", task.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => setDragState(null)}
                      title={`${task.name} (${task.time_seconds}s) — ${task.category}${task.fixed ? " [LOCKED]" : ""}`}
                    >
                      {h >= 14 ? (
                        <div className="px-1.5 w-full text-center leading-[1.05]">
                          <div
                            className="font-semibold truncate"
                            style={{
                              color: "#ffffff",
                              fontSize: h >= 28 ? 11 : 10,
                              textShadow: "0 1px 1px rgba(0,0,0,0.4)",
                            }}
                          >
                            {task.name}
                          </div>
                          {h >= 28 && (
                            <div className="mono font-bold" style={{ color: "#ffffff", fontSize: 10, textShadow: "0 1px 1px rgba(0,0,0,0.4)" }}>
                              {task.time_seconds}s
                            </div>
                          )}
                        </div>
                      ) : null}
                      {task.fixed && h >= 12 && (
                        <Lock className="absolute top-0.5 left-0.5 w-2.5 h-2.5" style={{ color: "#ffffff", filter: "drop-shadow(0 1px 1px rgba(0,0,0,0.5))" }}/>
                      )}
                    </div>
                  );
                })}

                {/* Empty placeholder if no tasks */}
                {tasks.length === 0 && (
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-center pointer-events-none"
                    style={{ height: 20, color: "#94a3b8", fontSize: 10 }}>
                    (empty)
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Station labels under each bar */}
        <div className="flex items-start" style={{ gap: gap + "px", paddingLeft: 10 }}>
          {perResource.map((rdata) => {
            const { resource, cycle_time, idle_time, overload, utilization } = rdata;
            const isBottleneck = bottleneck && bottleneck.resource.id === resource.id && cycle_time > 0;
            const isOverload = overload > 0;
            return (
              <div
                key={resource.id}
                className="flex flex-col items-center pt-1.5"
                style={{ width: barWidth }}
              >
                {/* Cycle time bar under each column (like TimerPro's annotation band) */}
                <div
                  className="w-full flex items-center justify-center mono font-bold text-white text-[11px] py-0.5 border border-black"
                  style={{
                    background: isOverload ? "#dc2626" : isBottleneck ? "#f59e0b" : "#475569",
                  }}
                >
                  {cycle_time.toFixed(1)}s
                </div>

                <div className="w-full text-center mt-1 flex flex-col items-center gap-0.5">
                  <div className="flex items-center gap-1 justify-center">
                    {resource.type === "operator"
                      ? <User className="w-3 h-3 text-slate-700"/>
                      : <Cpu className="w-3 h-3 text-slate-700"/>}
                    <input
                      value={resource.name}
                      onChange={e => renameResource(resource.id, e.target.value)}
                      className="bg-transparent text-[11px] font-semibold text-slate-800 text-center border-b border-transparent hover:border-slate-400 focus:border-slate-700 focus:outline-none w-full px-0"
                    />
                  </div>
                  <div className="text-[9px] mono text-slate-500 uppercase tracking-wider">
                    {resource.type} · {utilization.toFixed(0)}%
                  </div>
                  <div className="flex flex-wrap items-center gap-0.5 justify-center min-h-[14px] mt-0.5">
                    {isBottleneck && (
                      <span className="inline-block px-1 py-px text-[9px] mono font-bold text-white bg-amber-600 border border-black leading-tight">
                        BOTTLENECK
                      </span>
                    )}
                    {isOverload && (
                      <span className="inline-block px-1 py-px text-[9px] mono font-bold text-white bg-red-600 border border-black leading-tight">
                        +{overload.toFixed(0)}s
                      </span>
                    )}
                    {!isOverload && idle_time > takt_seconds * 0.25 && (
                      <span className="inline-block px-1 py-px text-[9px] mono font-bold text-slate-700 bg-slate-200 border border-slate-500 leading-tight">
                        IDLE {idle_time.toFixed(0)}s
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// METRICS PANEL
// ============================================================

function MetricsPanel({ metrics, scenario }) {
  const { total_work_content, line_balance, max_cycle, bottleneck, overloaded, num_resources, va_seconds, nva_seconds, required_seconds } = metrics;
  const { takt_seconds } = scenario;

  const balance_color = line_balance >= 85 ? "text-emerald-400" : line_balance >= 70 ? "text-amber-400" : "text-red-400";

  const va_pct = total_work_content > 0 ? (va_seconds / total_work_content * 100) : 0;
  const nva_pct = total_work_content > 0 ? (nva_seconds / total_work_content * 100) : 0;
  const req_pct = total_work_content > 0 ? (required_seconds / total_work_content * 100) : 0;

  return (
    <div className="p-3 border-b border-slate-800">
      <div className="flex items-center gap-2 mb-3">
        <TrendingUp className="w-3.5 h-3.5 text-emerald-400"/>
        <span className="text-[10px] mono uppercase tracking-wider text-slate-400">Line Metrics</span>
      </div>

      {/* Headline: Line Balance */}
      <div className="bg-slate-950 border border-slate-800 rounded p-3 mb-2">
        <div className="flex items-baseline justify-between">
          <div className="text-[10px] mono uppercase tracking-wider text-slate-500">Line Balance</div>
          <div className={cn("text-2xl font-bold mono", balance_color)}>{line_balance.toFixed(1)}<span className="text-sm text-slate-500">%</span></div>
        </div>
        <div className="mt-2 h-1.5 bg-slate-800 rounded-full overflow-hidden">
          <div className={cn("h-full transition-all", line_balance >= 85 ? "bg-emerald-500" : line_balance >= 70 ? "bg-amber-500" : "bg-red-500")} style={{ width: `${Math.min(100, line_balance)}%` }}/>
        </div>
      </div>

      {/* Grid of key metrics */}
      <div className="grid grid-cols-2 gap-1.5 mb-2">
        <MetricCell label="Takt" value={`${takt_seconds}s`} />
        <MetricCell label="Max Cycle" value={`${max_cycle.toFixed(0)}s`} alert={max_cycle > takt_seconds} />
        <MetricCell label="Work Content" value={`${total_work_content.toFixed(0)}s`} />
        <MetricCell label="Resources" value={num_resources} />
        <MetricCell label="Bottleneck" value={bottleneck?.resource.name || "—"} span={2} alert={!!bottleneck && bottleneck.cycle_time > takt_seconds} />
      </div>

      {/* VA / NVA breakdown */}
      <div className="bg-slate-950 border border-slate-800 rounded p-2.5">
        <div className="text-[10px] mono uppercase tracking-wider text-slate-500 mb-1.5">Work Mix</div>
        <div className="flex h-2 rounded-sm overflow-hidden mb-1.5">
          <div style={{ background: COLORS.va, width: `${va_pct}%` }} title={`VA ${va_pct.toFixed(1)}%`}/>
          <div style={{ background: COLORS.required, width: `${req_pct}%` }} title={`Required ${req_pct.toFixed(1)}%`}/>
          <div style={{ background: COLORS.nva, width: `${nva_pct}%` }} title={`NVA ${nva_pct.toFixed(1)}%`}/>
        </div>
        <div className="grid grid-cols-3 gap-1 text-[10px] mono">
          <div><span className="text-green-400">{va_pct.toFixed(0)}%</span> <span className="text-slate-500">VA</span></div>
          <div><span className="text-blue-400">{req_pct.toFixed(0)}%</span> <span className="text-slate-500">Req</span></div>
          <div><span className="text-red-400">{nva_pct.toFixed(0)}%</span> <span className="text-slate-500">NVA</span></div>
        </div>
      </div>

      {overloaded.length > 0 && (
        <div className="mt-2 bg-red-950/40 border border-red-900/60 rounded p-2">
          <div className="flex items-center gap-1.5 text-[11px] text-red-300 font-medium">
            <AlertTriangle className="w-3 h-3"/> {overloaded.length} resource(s) over takt
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCell({ label, value, alert, span = 1 }) {
  return (
    <div className={cn("bg-slate-950 border border-slate-800 rounded px-2 py-1.5", span === 2 && "col-span-2")}>
      <div className="text-[9px] mono uppercase tracking-wider text-slate-500">{label}</div>
      <div className={cn("text-sm mono font-semibold truncate", alert ? "text-red-400" : "text-slate-200")}>{value}</div>
    </div>
  );
}

// ============================================================
// WARNINGS PANEL
// ============================================================

function WarningsPanel({ warnings, setSelectedTaskId }) {
  const errors = warnings.filter(w => w.level === "error");
  const warns = warnings.filter(w => w.level === "warn");

  return (
    <div className="p-3 border-b border-slate-800">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className={cn("w-3.5 h-3.5", warnings.length === 0 ? "text-slate-600" : errors.length > 0 ? "text-red-400" : "text-amber-400")}/>
          <span className="text-[10px] mono uppercase tracking-wider text-slate-400">Validation</span>
        </div>
        {warnings.length === 0 ? <Check className="w-3.5 h-3.5 text-emerald-400"/> : <span className="text-[10px] mono text-slate-500">{warnings.length}</span>}
      </div>

      {warnings.length === 0 ? (
        <div className="text-[11px] text-emerald-400 bg-emerald-950/30 border border-emerald-900/50 rounded px-2 py-1.5">
          All constraints satisfied
        </div>
      ) : (
        <div className="space-y-1 max-h-48 overflow-y-auto">
          {[...errors, ...warns].map((w, i) => (
            <div
              key={i}
              onClick={() => w.task_id && setSelectedTaskId(w.task_id)}
              className={cn(
                "text-[11px] px-2 py-1.5 rounded border cursor-pointer leading-snug",
                w.level === "error"
                  ? "bg-red-950/30 border-red-900/50 text-red-200 hover:bg-red-950/50"
                  : "bg-amber-950/30 border-amber-900/50 text-amber-200 hover:bg-amber-950/50"
              )}
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3 h-3 flex-shrink-0 mt-0.5"/>
                <span>{w.msg}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================
// TASK DETAIL PANEL
// ============================================================

function TaskDetailPanel({ task, scenario, updateTask, deleteTask, toggleLock, editing, setEditing }) {
  const [local, setLocal] = useState(task);
  const { resources, tasks } = scenario;

  useEffect(() => { setLocal(task); }, [task.id]);

  const commit = (patch) => {
    setLocal(l => ({...l, ...patch}));
    updateTask(task.id, patch);
  };

  const togglePrecedence = (pid) => {
    const current = local.precedence || [];
    const next = current.includes(pid) ? current.filter(x => x !== pid) : [...current, pid];
    commit({ precedence: next });
  };

  const validResources = resources.filter(r => {
    if (local.resource_type === "operator") return r.type === "operator";
    if (local.resource_type === "machine") return r.type === "machine";
    return true;
  });

  return (
    <div className="p-3 border-t border-slate-800">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Edit2 className="w-3.5 h-3.5 text-slate-400"/>
          <span className="text-[10px] mono uppercase tracking-wider text-slate-400">Task Details</span>
        </div>
        <div className="flex gap-1">
          <IconBtn onClick={() => toggleLock(task.id)} title={task.fixed ? "Unlock" : "Lock"} className="!py-1 !px-1.5">
            {task.fixed ? <Lock className="w-3 h-3 text-amber-400"/> : <Unlock className="w-3 h-3"/>}
          </IconBtn>
          <IconBtn onClick={() => { if (confirm("Delete this task?")) deleteTask(task.id); }} title="Delete" className="!py-1 !px-1.5 hover:!bg-red-950 hover:!border-red-800">
            <Trash2 className="w-3 h-3 text-red-400"/>
          </IconBtn>
        </div>
      </div>

      <div className="space-y-2.5">
        <Field label="Name">
          <input
            value={local.name}
            onChange={e => commit({ name: e.target.value })}
            className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
          />
        </Field>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Duration (s)">
            <input
              type="number" min={0} step={0.5}
              value={local.time_seconds}
              onChange={e => commit({ time_seconds: Math.max(0, parseFloat(e.target.value) || 0) })}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs mono text-slate-200 focus:border-emerald-500 focus:outline-none"
            />
          </Field>
          <Field label="Sequence">
            <input
              type="number"
              value={local.sequence}
              onChange={e => commit({ sequence: parseInt(e.target.value) || 0 })}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs mono text-slate-200 focus:border-emerald-500 focus:outline-none"
            />
          </Field>
        </div>

        <Field label="Category">
          <div className="grid grid-cols-3 gap-1">
            {["VA", "Required", "NVA"].map(c => (
              <button
                key={c}
                onClick={() => commit({ category: c })}
                className={cn(
                  "px-2 py-1 text-[11px] font-medium border rounded transition-colors",
                  local.category === c
                    ? c === "VA" ? "bg-green-900/40 border-green-600 text-green-200"
                    : c === "Required" ? "bg-blue-900/40 border-blue-600 text-blue-200"
                    : "bg-red-900/40 border-red-600 text-red-200"
                    : "bg-slate-950 border-slate-700 text-slate-400 hover:bg-slate-800"
                )}
              >{c}</button>
            ))}
          </div>
        </Field>

        <Field label="Resource type">
          <div className="grid grid-cols-3 gap-1">
            {["operator", "machine", "shared"].map(rt => (
              <button
                key={rt}
                onClick={() => commit({ resource_type: rt })}
                className={cn(
                  "px-2 py-1 text-[11px] font-medium border rounded capitalize transition-colors",
                  local.resource_type === rt ? "bg-blue-900/40 border-blue-600 text-blue-200" : "bg-slate-950 border-slate-700 text-slate-400 hover:bg-slate-800"
                )}
              >{rt}</button>
            ))}
          </div>
        </Field>

        <Field label="Assigned resource">
          <select
            value={local.assigned_resource}
            onChange={e => commit({ assigned_resource: e.target.value })}
            className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            {validResources.map(r => (
              <option key={r.id} value={r.id}>{r.name} ({r.type})</option>
            ))}
          </select>
        </Field>

        <Field label={`Precedence (${local.precedence.length})`}>
          <div className="max-h-28 overflow-y-auto bg-slate-950 border border-slate-700 rounded">
            {tasks.filter(t => t.id !== task.id).sort((a,b)=>a.sequence-b.sequence).map(t => (
              <label key={t.id} className="flex items-center gap-1.5 px-2 py-1 hover:bg-slate-900 cursor-pointer text-[11px]">
                <input
                  type="checkbox"
                  checked={local.precedence.includes(t.id)}
                  onChange={() => togglePrecedence(t.id)}
                  className="accent-emerald-500"
                />
                <span className="text-slate-500 mono text-[10px]">{t.id}</span>
                <span className="text-slate-300 truncate">{t.name}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-[9px] mono uppercase tracking-wider text-slate-500 mb-1">{label}</label>
      {children}
    </div>
  );
}

// ============================================================
// LOAD MODAL
// ============================================================

function LoadModal({ scenarios, onLoad, onDelete, onClose }) {
  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-6" onClick={onClose}>
      <div className="bg-slate-900 border border-slate-700 rounded-lg shadow-2xl w-full max-w-lg" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-emerald-400"/>
            <span className="text-sm font-semibold">Load Scenario</span>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-200"><X className="w-4 h-4"/></button>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {scenarios.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No saved scenarios yet</div>
          ) : (
            scenarios.map(s => (
              <div key={s.id} className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 hover:bg-slate-800/50">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-slate-200 font-medium truncate">{s.name}</div>
                  <div className="text-[10px] mono text-slate-500">Updated {new Date(s.updated_at).toLocaleString()}</div>
                </div>
                <div className="flex items-center gap-1.5 ml-2">
                  <IconBtn onClick={() => onLoad(s.id)}>Load</IconBtn>
                  <IconBtn onClick={() => { if (confirm(`Delete "${s.name}"?`)) onDelete(s.id); }} className="hover:!bg-red-950 hover:!border-red-800">
                    <Trash2 className="w-3 h-3 text-red-400"/>
                  </IconBtn>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// COMPARE MODAL
// ============================================================

function CompareModal({ current, currentMetrics, scenarios, selectedId, onSelect, compareScenario, compareMetrics, onClose }) {
  const delta = (a, b) => {
    if (a === undefined || b === undefined) return null;
    const d = a - b;
    return d;
  };

  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-6" onClick={onClose}>
      <div className="bg-slate-900 border border-slate-700 rounded-lg shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 flex-shrink-0">
          <div className="flex items-center gap-2">
            <GitCompare className="w-4 h-4 text-emerald-400"/>
            <span className="text-sm font-semibold">Compare Scenarios</span>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-200"><X className="w-4 h-4"/></button>
        </div>

        <div className="px-4 py-3 border-b border-slate-800">
          <label className="text-[10px] mono uppercase tracking-wider text-slate-500 block mb-1.5">Compare current with:</label>
          <select
            value={selectedId || ""}
            onChange={e => onSelect(e.target.value)}
            className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-sm text-slate-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="">— Select a saved scenario —</option>
            {scenarios.filter(s => s.id !== current.id).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>

        {compareScenario && compareMetrics ? (
          <div className="overflow-y-auto p-4">
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div className="bg-slate-950 border border-slate-800 rounded p-2.5">
                <div className="text-[10px] mono uppercase tracking-wider text-slate-500 mb-0.5">Current (A)</div>
                <div className="text-sm font-semibold text-slate-200 truncate">{current.name}</div>
              </div>
              <div className="bg-slate-950 border border-blue-800/50 rounded p-2.5">
                <div className="text-[10px] mono uppercase tracking-wider text-blue-400 mb-0.5">Comparison (B)</div>
                <div className="text-sm font-semibold text-slate-200 truncate">{compareScenario.name}</div>
              </div>
            </div>

            <div className="space-y-1.5">
              <CompareRow label="Line Balance" a={currentMetrics.line_balance} b={compareMetrics.line_balance} unit="%" higherIsBetter={true} fmt={v => v.toFixed(1)}/>
              <CompareRow label="Max Cycle Time" a={currentMetrics.max_cycle} b={compareMetrics.max_cycle} unit="s" higherIsBetter={false} fmt={v => v.toFixed(1)}/>
              <CompareRow label="Total Work Content" a={currentMetrics.total_work_content} b={compareMetrics.total_work_content} unit="s" higherIsBetter={false} fmt={v => v.toFixed(1)}/>
              <CompareRow label="Takt Time" a={current.takt_seconds} b={compareScenario.takt_seconds} unit="s" higherIsBetter={null} fmt={v => v.toFixed(1)}/>
              <CompareRow label="# Resources" a={currentMetrics.num_resources} b={compareMetrics.num_resources} unit="" higherIsBetter={false} fmt={v => v}/>
              <CompareRow label="# Overloaded" a={currentMetrics.overloaded.length} b={compareMetrics.overloaded.length} unit="" higherIsBetter={false} fmt={v => v}/>
              <CompareRow label="VA time" a={currentMetrics.va_seconds} b={compareMetrics.va_seconds} unit="s" higherIsBetter={true} fmt={v => v.toFixed(1)}/>
              <CompareRow label="NVA time" a={currentMetrics.nva_seconds} b={compareMetrics.nva_seconds} unit="s" higherIsBetter={false} fmt={v => v.toFixed(1)}/>
              <CompareRow label="Bottleneck" a={currentMetrics.bottleneck?.resource.name || "—"} b={compareMetrics.bottleneck?.resource.name || "—"} text={true}/>
            </div>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-slate-500">Select a scenario above to compare</div>
        )}
      </div>
    </div>
  );
}

function CompareRow({ label, a, b, unit = "", higherIsBetter, fmt, text }) {
  if (text) {
    return (
      <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center px-3 py-2 bg-slate-950 border border-slate-800 rounded">
        <div className="text-xs text-slate-400">{label}</div>
        <div className="mono text-sm text-slate-200 text-right min-w-[80px]">{a}</div>
        <div className="text-slate-600">→</div>
        <div className="mono text-sm text-blue-300 text-right min-w-[80px]">{b}</div>
      </div>
    );
  }
  const d = b - a;
  const pct = a !== 0 ? (d / a) * 100 : 0;
  const isImprovement = higherIsBetter === null ? null : (higherIsBetter ? d > 0 : d < 0);
  const deltaColor = d === 0 ? "text-slate-500" : isImprovement === null ? "text-slate-300" : isImprovement ? "text-emerald-400" : "text-red-400";
  return (
    <div className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-3 items-center px-3 py-2 bg-slate-950 border border-slate-800 rounded">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="mono text-sm text-slate-200 text-right min-w-[60px]">{fmt(a)}{unit}</div>
      <div className="text-slate-600 text-xs">→</div>
      <div className="mono text-sm text-blue-300 text-right min-w-[60px]">{fmt(b)}{unit}</div>
      <div className={cn("mono text-[11px] text-right min-w-[60px] font-semibold", deltaColor)}>
        {d === 0 ? "=" : `${d > 0 ? "+" : ""}${fmt(d)}${unit}`}
      </div>
    </div>
  );
}
