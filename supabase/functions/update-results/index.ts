import { response, supabase } from "../_shared/oddize.ts";

function cronAuthorized(request: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  return !secret || request.headers.get("x-cron-secret") === secret;
}

function normalized(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function teamMatches(ourName: string, espnTeam: Record<string, unknown>) {
  const target = normalized(ourName);
  const aliases = [espnTeam.displayName, espnTeam.shortDisplayName, espnTeam.abbreviation]
    .filter(Boolean).map((name) => normalized(String(name)));
  return aliases.some((alias) => alias === target || alias.includes(target) || target.includes(alias));
}

function easternDateFor(date: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date).replaceAll("-", "");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  if (!cronAuthorized(request)) return response({ error: "Unauthorized" }, 401);
  try {
    const { data: games, error } = await supabase
      .from("games")
      .select("id, sport, away_team, home_team, start_time")
      .eq("game_status", "active");
    if (error) throw error;
    let updated = 0;

    for (const game of games ?? []) {
      const league = game.sport === "nba" ? "nba" : "mens-college-basketball";
      const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/${league}/scoreboard?dates=${easternDateFor(new Date(game.start_time))}`;
      const scoreboard = await (await fetch(url)).json();
      const match = (scoreboard.events ?? []).find((event: any) => {
        const competitors = event.competitions?.[0]?.competitors ?? [];
        return competitors.some((item: any) => teamMatches(game.away_team, item.team)) &&
          competitors.some((item: any) => teamMatches(game.home_team, item.team));
      });
      const competition = match?.competitions?.[0];
      if (!match || !competition || match.status?.type?.completed !== true) continue;

      const home = competition.competitors.find((item: any) => item.homeAway === "home");
      const away = competition.competitors.find((item: any) => item.homeAway === "away");
      if (!home || !away) continue;
      const homeScore = Number(home.score);
      const awayScore = Number(away.score);
      const winner = homeScore > awayScore ? game.home_team : game.away_team;
      const loser = homeScore > awayScore ? game.away_team : game.home_team;
      await supabase.from("games").update({
        game_status: "result",
        winner,
        loser,
        home_score: homeScore,
        away_score: awayScore,
        result_updated_at: new Date().toISOString(),
      }).eq("id", game.id);
      const betResult = homeScore === awayScore
        ? "void"
        : winner === (await getFavorite(game.id)) ? "win" : "loss";
      await supabase.from("bets").update({
        bet_status: betResult,
        winner,
        loser,
        final_score: `${awayScore}-${homeScore}`,
        graded_at: new Date().toISOString(),
      }).eq("game_id", game.id);
      updated++;
    }
    return response({ updated });
  } catch (error) {
    console.error(error);
    return response({ error: String(error) }, 500);
  }
});

async function getFavorite(gameId: number) {
  const { data } = await supabase.from("bets").select("favorite_team").eq("game_id", gameId).maybeSingle();
  return data?.favorite_team;
}
