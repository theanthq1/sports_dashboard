import { response, supabase } from "../_shared/oddize.ts";

function cronAuthorized(request: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  return !secret || request.headers.get("x-cron-secret") === secret;
}

function normalized(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function teamMatches(ourName: string, apiTeam: string) {
  const target = normalized(ourName);
  const aliases = [apiTeam].filter(Boolean).map((name) => normalized(name));
  return aliases.some((alias) => alias && (alias === target || alias.includes(target) || target.includes(alias)));
}

async function oddsApiScoreboard(sport: string) {
  const sportKey = sport === "nba" ? "basketball_nba" : "basketball_ncaab";
  const apiKey = Deno.env.get("ODDS_API_KEY");
  if (!apiKey) throw new Error("Missing ODDS_API_KEY Edge Function secret.");

  const url = new URL(`https://api.the-odds-api.com/v4/sports/${sportKey}/scores/`);
  url.searchParams.set("daysFrom", "3");
  url.searchParams.set("dateFormat", "iso");
  url.searchParams.set("apiKey", apiKey);
  const result = await fetch(url, { headers: { "Accept": "application/json" } });
  const text = await result.text();
  if (!result.ok) throw new Error(`The Odds API returned HTTP ${result.status}: ${text.slice(0, 200)}`);
  try {
    const events = JSON.parse(text);
    if (!Array.isArray(events)) throw new Error("response was not a list of events");
    return events;
  } catch (error) {
    throw new Error(`The Odds API returned invalid JSON: ${String(error)}; body: ${text.slice(0, 120)}`);
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return response({}, 204);
  if (!cronAuthorized(request)) return response({ error: "Unauthorized" }, 401);
  try {
    const now = new Date();
    const { data: games, error } = await supabase
      .from("games")
      .select("id, event_id, sport, away_team, home_team, start_time")
      .in("game_status", ["waiting", "pre_game", "active"])
      .lte("start_time", now.toISOString());
    if (error) throw error;
    if (!games?.length) return response({ updated: 0, checked: 0 });

    // One scoreboard request per sport covers recent finals and current games.
    const groups = new Map<string, typeof games>();
    for (const game of games) {
      const group = groups.get(game.sport) ?? [];
      group.push(game);
      groups.set(game.sport, group);
    }
    let updated = 0;
    let failedGroups = 0;
    for (const [key, group] of groups) {
      let events: any[];
      try {
        events = await oddsApiScoreboard(key);
      } catch (error) {
        failedGroups++;
        console.error(`The Odds API score lookup failed for ${key}; will retry next run:`, error);
        continue;
      }

      for (const game of group) {
        try {
          const match = events.find((event: any) =>
            teamMatches(game.home_team, event.home_team ?? "") &&
            teamMatches(game.away_team, event.away_team ?? "")
          );
          if (!match || match.completed !== true || !Array.isArray(match.scores)) continue;
          const homeEntry = match.scores.find((score: any) => score.name === match.home_team);
          const awayEntry = match.scores.find((score: any) => score.name === match.away_team);
          if (!homeEntry || !awayEntry) continue;
          const homeScore = Number(homeEntry.score);
          const awayScore = Number(awayEntry.score);
          if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;

          const winner = homeScore > awayScore ? game.home_team : game.away_team;
          const loser = homeScore > awayScore ? game.away_team : game.home_team;
          const { error: updateError } = await supabase.from("games").update({
            game_status: "result",
            winner,
            loser,
            home_score: homeScore,
            away_score: awayScore,
            result_updated_at: new Date().toISOString(),
          }).eq("id", game.id);
          if (updateError) throw updateError;

          const { data: bet } = await supabase.from("bets")
            .select("favorite_team")
            .eq("game_id", game.id)
            .maybeSingle();
          if (bet) {
            await supabase.from("bets").update({
              bet_status: homeScore === awayScore ? "void" : winner === bet.favorite_team ? "win" : "loss",
              winner,
              loser,
              final_score: `${awayScore}-${homeScore}`,
              graded_at: new Date().toISOString(),
            }).eq("game_id", game.id);
          }
          updated++;
        } catch (error) {
          console.error(`Could not save result for ${game.away_team} at ${game.home_team}:`, error);
        }
      }
    }
    return response({ updated, checked: games.length, failed_scoreboard_groups: failedGroups });
  } catch (error) {
    console.error(error);
    return response({ error: String(error) }, 500);
  }
});
