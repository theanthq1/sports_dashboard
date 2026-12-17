import { dateInEasternTime, oddizeGames, response, supabase } from "../_shared/oddize.ts";

function cronAuthorized(request: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  return !secret || request.headers.get("x-cron-secret") === secret;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  if (!cronAuthorized(request)) return response({ error: "Unauthorized" }, 401);
  try {
    const now = new Date().toISOString();
    const { data: checks, error: claimError } = await supabase
      .rpc("claim_due_checks", { p_now: now });
    if (claimError) throw claimError;
    if (!checks?.length) return response({ processed: 0 });

    const groups = new Map<string, typeof checks>();
    for (const check of checks) {
      const group = groups.get(check.target_time) ?? [];
      group.push(check);
      groups.set(check.target_time, group);
    }

    let processed = 0;
    for (const [targetTime, batch] of groups) {
      try {
        const { data: games, error: gamesError } = await supabase
          .from("games")
          .select("id, event_id, sport, away_team, home_team, game_status")
          .in("id", batch.map((item) => item.game_id));
        if (gamesError) throw gamesError;
        if (!games?.length) continue;

        const sport = games[0].sport;
        const odds = await oddizeGames(sport, dateInEasternTime());
        const oddsByEvent = new Map(odds.events.map((game) => [game.event_id, game]));

        for (const game of games) {
          const liveGame = oddsByEvent.get(game.event_id);
          const { data: openingLines } = await supabase
            .from("game_lines")
            .select("id, sportsbook, team, opening_spread, fifteen_minute_spread")
            .eq("game_id", game.id);

          let missing = !liveGame || !openingLines?.length;
          let moved = false;
          for (const opening of openingLines ?? []) {
            const current = liveGame?.odds?.find((odd) =>
              odd.offer_type === "s" && odd.book === opening.sportsbook && odd.team === opening.team
            );
            const currentSpread = current?.line ?? null;
            const status = currentSpread === null || opening.opening_spread === null
              ? "missing"
              : currentSpread === opening.opening_spread ? "unchanged" : "moved";
            opening.fifteen_minute_spread = currentSpread;
            missing ||= status === "missing";
            moved ||= status === "moved";
            await supabase.from("game_lines").update({
              fifteen_minute_spread: currentSpread,
              line_status: status,
              checked_at: now,
            }).eq("id", opening.id);
          }

          const lineStatus = missing ? "missing" : moved ? "moved" : "unchanged";
          await supabase.from("games").update({
            game_status: "pre_game",
            line_status: lineStatus,
          }).eq("id", game.id);

          if (lineStatus === "unchanged") {
            const lineFor = (book: string, team: string) => openingLines?.find((line) =>
              line.sportsbook === book && line.team === team
            );
            const circaFavorite = openingLines?.find((line) =>
              line.sportsbook === "circa" && Number(line.opening_spread) < 0
            );
            const circaAway = lineFor("circa", game.away_team);
            const circaHome = lineFor("circa", game.home_team);
            const pinnacleAway = lineFor("pin", game.away_team);
            const pinnacleHome = lineFor("pin", game.home_team);

            if (circaFavorite && circaAway && circaHome && pinnacleAway && pinnacleHome) {
              await supabase.from("bets").upsert({
                game_id: game.id,
                event_id: game.event_id,
                bet_type: "6V",
                favorite_team: circaFavorite.team,
                circa_opening_spread: circaFavorite.team === circaAway.team
                  ? circaAway.opening_spread : circaHome.opening_spread,
                pinnacle_opening_spread: circaFavorite.team === circaAway.team
                  ? pinnacleAway.opening_spread : pinnacleHome.opening_spread,
                circa_fifteen_minute_spread: circaFavorite.team === circaAway.team
                  ? circaAway.fifteen_minute_spread : circaHome.fifteen_minute_spread,
                pinnacle_fifteen_minute_spread: circaFavorite.team === circaAway.team
                  ? pinnacleAway.fifteen_minute_spread : pinnacleHome.fifteen_minute_spread,
                bet_status: "pending",
              }, { onConflict: "game_id" });
            }
          }

          await supabase.from("scheduled_checks").update({
            status: "completed",
            processed_at: now,
          }).eq("game_id", game.id);
          processed++;
        }
        console.log(`Processed ${batch.length} game(s) for ${targetTime}`);
      } catch (error) {
        await supabase.from("scheduled_checks").update({
          status: "failed",
          error_message: String(error),
        }).in("id", batch.map((item) => item.id));
        console.error(error);
      }
    }
    return response({ processed });
  } catch (error) {
    console.error(error);
    return response({ error: String(error) }, 500);
  }
});
