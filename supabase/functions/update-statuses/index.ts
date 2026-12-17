import { response, supabase } from "../_shared/oddize.ts";

function cronAuthorized(request: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  return !secret || request.headers.get("x-cron-secret") === secret;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  if (!cronAuthorized(request)) return response({ error: "Unauthorized" }, 401);
  try {
    const now = new Date().toISOString();
    const { data: games, error } = await supabase
      .from("games")
      .select("id, game_status, start_time")
      .in("game_status", ["waiting", "pre_game"])
      .lte("start_time", now);
    if (error) throw error;
    if (games?.length) {
      await supabase.from("games").update({ game_status: "active" })
        .in("id", games.map((game) => game.id));
    }
    return response({ updated: games?.length ?? 0 });
  } catch (error) {
    console.error(error);
    return response({ error: String(error) }, 500);
  }
});
