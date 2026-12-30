import { NextRequest, NextResponse } from "next/server";
import { fetchWithTimeout } from "@/lib/request-timeout";

const isValidCoordinate = (value: number, min: number, max: number) =>
  Number.isFinite(value) && value >= min && value <= max;

export async function GET(request: NextRequest) {
  const latitude = Number(request.nextUrl.searchParams.get("latitude"));
  const longitude = Number(request.nextUrl.searchParams.get("longitude"));

  if (!isValidCoordinate(latitude, -90, 90) || !isValidCoordinate(longitude, -180, 180)) {
    return NextResponse.json({ error: "Invalid coordinates." }, { status: 400 });
  }

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(latitude));
  url.searchParams.set("longitude", String(longitude));
  url.searchParams.set("current", "temperature_2m,weather_code");
  url.searchParams.set("timezone", "auto");

  try {
    const response = await fetchWithTimeout(url, { cache: "no-store" }, 2_500);
    if (!response.ok) {
      return NextResponse.json({ error: "Weather service unavailable." }, { status: 502 });
    }

    const payload = await response.json();
    return NextResponse.json({
      temperature: payload?.current?.temperature_2m,
      weather_code: payload?.current?.weather_code,
    });
  } catch {
    return NextResponse.json({ error: "Weather service unavailable." }, { status: 502 });
  }
}
