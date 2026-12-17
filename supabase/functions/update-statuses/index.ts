import { response, supabase } from "../_shared/oddize.ts";

function cronAuthorized(request: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  return !secret || request.headers.get("x-cron-secret") === secret;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  if (!cronAuthorized(request)) return response({ error: "Unauthorized" }, 401);

  try {
    const now = new Date();
    const nowIso = now.toISOString();
    const pregameCutoff = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

    const { data: games, error } = await supabase
      .from("games")
      .select("id, start_time, game_status")
      .in("game_status", ["waiting", "pre_game", "active"]);

    if (error) throw error;

    let updated = 0;

    for (const game of games ?? []) {
      const start = new Date(game.start_time);
      if (Number.isNaN(start.getTime())) continue;

      let status: string;
      if (start <= now) {
        status = "active";
      } else if (start <= new Date(pregameCutoff)) {
        status = "pre_game";
      } else {
        status = "waiting";
      }

      if (status !== game.game_status) {
        const { error: updateError } = await supabase
          .from("games")
          .update({ game_status: status })
          .eq("id", game.id);

        if (updateError) throw updateError;
        updated++;
      }
    }

    return response({ checked: games?.length ?? 0, updated });
  } catch (error) {
    console.error("update-statuses failed:", error);
    return response({ error: String(error) }, 500);
  }
});