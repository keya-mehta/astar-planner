// A* Planner — connection settings.
// These two values come from the Supabase project (Project Settings → API).
// Both are safe to publish: the anon key only allows what the database rules permit,
// and the rules only let each signed-in person read and write their own grades.
window.PLANNER_CONFIG = {
  supabaseUrl: "https://nmtelnlthgkdthmjjkmf.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5tdGVsbmx0aGdrZHRobWpqa21mIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA5NTI3MzAsImV4cCI6MjEwNjUyODczMH0.E74HYEHBFKaKCRstSToSNDe5um_64Me0Ns8zuXfOIyc"
};
