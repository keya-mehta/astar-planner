// A* Planner — connection settings.
// These two values come from the Supabase project (Project Settings → API).
// Both are safe to publish: the anon key only allows what the database rules permit,
// and the rules only let each signed-in person read and write their own grades.
// Left empty, the planner runs without accounts and saves everything in this browser only.
window.PLANNER_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: ""
};
