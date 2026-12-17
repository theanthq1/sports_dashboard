import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("DB_SECRET_KEY")!,
);

const API_URL = "https://oddize.com/api/v1/odds/latest";

export type OddizeGame = {
  event_id: string;
  sport: string;
  team1: string;
  team2: string;
  start_date: string;
  odds?: Array<{
    book: string;
    book_name?: string;
    team: string;
    offer_type: string;
    open_line?: number | null;
    line?: number | null;
  }>;
};

export async function oddizeGames(sport: string, date: string) {
  const url = new URL(API_URL);
  url.searchParams.set("sport", sport);
  url.searchParams.set("date", date);
  url.searchParams.set("books", "circa");
  url.searchParams.append("books", "pin");
  url.searchParams.set("offer_types", "s");
  url.searchParams.set("limit", "500");

  const response = await fetch(url, {
    headers: {
      "X-API-Key": Deno.env.get("ODDIZE_API_KEY")!,
      "User-Agent": "SportsDashboard/1.0",
      "Accept": "application/json",
    },
  });
  if (!response.ok) {
    throw new Error(`Oddize returned HTTP ${response.status}: ${await response.text()}`);
  }
  return await response.json() as { events: OddizeGame[]; count: number };
}

export function dateInEasternTime() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function response(body: unknown, status = 200) {
  const responseBody = status === 204 ? null : JSON.stringify(body);

  return new Response(responseBody, {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    },
  });
}