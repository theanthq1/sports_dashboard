import { dateInEasternTime, oddizeGames, response, supabase } from "../_shared/oddize.ts";

function openingLinesMatch(game: any) {
  const spread = (book: string, team: string) =>
    game.odds?.find((odd: any) =>
      odd.book === book && odd.team === team && odd.offer_type === "s"
    )?.open_line;

  return [game.team1, game.team2].every((team: string) => {
    const circa = spread("circa", team);
    const pinnacle = spread("pin", team);
    return circa !== null && circa !== undefined &&
      pinnacle !== null && pinnacle !== undefined &&
      Number(circa) === Number(pinnacle);
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  try {
    const token = request.headers.get("Authorization")?.replace("Bearer ", "");
    if (!token) return response({ error: "Sign in first." }, 401);
    const { data: userData } = await supabase.auth.getUser(token);
    if (!userData.user) return response({ error: "Sign in first." }, 401);

    const body = await request.json().catch(() => ({}));
    const sport = body.sport === "nba" ? "nba" : "ncaabm";
    const runDate = dateInEasternTime();

    const { data: existing } = await supabase
      .from("runs")
      .select("id, status")
      .eq("sport", sport)
      .eq("run_date", runDate)
      .maybeSingle();
    if (existing) {
      return response({ message: "A run already exists for today.", run: existing });
    }

    const odds = await oddizeGames(sport, runDate);
    const eligibleEvents = odds.events.filter(openingLinesMatch);
    const { data: run, error: runError } = await supabase
      .from("runs")
      .insert({ sport, run_date: runDate })
      .select()
      .single();
    if (runError) throw runError;

    const games = eligibleEvents.map((game) => ({
      run_id: run.id,
      event_id: game.event_id,
      sport,
      away_team: game.team1 || "Unknown away team",
      home_team: game.team2 || "Unknown home team",
      start_time: game.start_date,
    }));
    if (games.length) {
      const { error } = await supabase.from("games").insert(games);
      if (error) throw error;
    }

    const { data: insertedGames, error: gameError } = await supabase
      .from("games")
      .select("id, event_id")
      .eq("run_id", run.id);
    if (gameError) throw gameError;

    const gameByEvent = new Map(insertedGames.map((game) => [game.event_id, game.id]));
    const lines = [];
    const checks = [];
    for (const game of eligibleEvents) {
      const gameId = gameByEvent.get(game.event_id);
      if (!gameId) continue;
      for (const odd of game.odds ?? []) {
        if (odd.offer_type !== "s" || !["circa", "pin"].includes(odd.book)) continue;
        lines.push({
          game_id: gameId,
          sportsbook: odd.book,
          team: odd.team,
          opening_spread: odd.open_line,
        });
      }
      checks.push({
        game_id: gameId,
        target_time: new Date(new Date(game.start_date).getTime() - 15 * 60 * 1000).toISOString(),
      });
    }
    if (lines.length) {
      const { error } = await supabase.from("game_lines").insert(lines);
      if (error) throw error;
    }
    if (checks.length) {
      const { error } = await supabase.from("scheduled_checks").insert(checks);
      if (error) throw error;
    }

    return response({
      run,
      games_loaded: games.length,
      games_excluded: odds.events.length - eligibleEvents.length,
      message: "Today's games were scheduled. Games with missing or mismatched openers were excluded.",
    });
  } catch (error) {
    console.error(error);
    return response({ error: String(error) }, 500);
  }
});
