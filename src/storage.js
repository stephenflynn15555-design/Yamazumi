// Provides `window.storage` backed by Supabase so App.jsx needs no changes.
// The app uses keys:
//   yamazumi:index       -> list of { id, name, updated_at }
//   yamazumi:scn:<id>    -> full scenario JSON
// We map those onto rows in the `scenarios` table.
//
// "index" is derived on the fly via SELECT, so we ignore writes to it and
// compute reads from a query.

import { supabase } from "./supabase";

const SCN_PREFIX = "yamazumi:scn:";
const INDEX_KEY = "yamazumi:index";

async function currentUserId() {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id || null;
}

async function getIndex() {
  const uid = await currentUserId();
  if (!uid) return [];
  const { data, error } = await supabase
    .from("scenarios")
    .select("id, name, updated_at")
    .eq("owner_id", uid)
    .order("updated_at", { ascending: false });
  if (error) {
    console.error("getIndex:", error);
    return [];
  }
  return data || [];
}

async function getScenario(id) {
  const { data, error } = await supabase
    .from("scenarios")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("getScenario:", error);
    return null;
  }
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    takt_seconds: Number(data.takt_seconds),
    resources: data.resources || [],
    tasks: data.tasks || [],
    created_at: data.created_at,
    updated_at: data.updated_at,
  };
}

async function upsertScenario(scenario) {
  const uid = await currentUserId();
  if (!uid) throw new Error("Not signed in");
  const row = {
    id: scenario.id,
    owner_id: uid,
    name: scenario.name,
    takt_seconds: scenario.takt_seconds,
    resources: scenario.resources,
    tasks: scenario.tasks,
  };
  const { error } = await supabase.from("scenarios").upsert(row);
  if (error) throw error;
}

async function deleteScenario(id) {
  const { error } = await supabase.from("scenarios").delete().eq("id", id);
  if (error) throw error;
}

export function installStorageShim() {
  window.storage = {
    async get(key) {
      if (key === INDEX_KEY) {
        const idx = await getIndex();
        return { key, value: JSON.stringify(idx), shared: false };
      }
      if (key.startsWith(SCN_PREFIX)) {
        const id = key.slice(SCN_PREFIX.length);
        const scn = await getScenario(id);
        return scn ? { key, value: JSON.stringify(scn), shared: false } : null;
      }
      return null;
    },
    async set(key, value) {
      if (key === INDEX_KEY) {
        // Derived column; ignore writes.
        return { key, value, shared: false };
      }
      if (key.startsWith(SCN_PREFIX)) {
        const scenario = JSON.parse(value);
        await upsertScenario(scenario);
        return { key, value, shared: false };
      }
      return { key, value, shared: false };
    },
    async delete(key) {
      if (key.startsWith(SCN_PREFIX)) {
        await deleteScenario(key.slice(SCN_PREFIX.length));
      }
      return { key, deleted: true, shared: false };
    },
    async list() {
      const idx = await getIndex();
      return { keys: idx.map((s) => SCN_PREFIX + s.id), shared: false };
    },
  };
}
