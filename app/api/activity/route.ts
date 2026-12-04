import { NextResponse } from "next/server";
import { getMonikaActivity } from "@/lib/activity";

export async function GET() {
  const activity = await getMonikaActivity();
  return NextResponse.json(activity);
}
