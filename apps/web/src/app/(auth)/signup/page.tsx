import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Hexagon } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { SignupForm } from "@/app/(auth)/signup/signup-form";
import { isSignupAllowed } from "@/lib/auth/cookie";
import { getSession } from "@/lib/auth/session";
import { safeNext } from "@/lib/auth/next-path";

export const metadata: Metadata = {
  title: "Create account",
};

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  if (!isSignupAllowed()) redirect("/login");

  const session = await getSession();
  if (session) redirect("/overview");

  const params = await searchParams;

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm">
        <CardHeader className="space-y-2">
          <Link
            href="/"
            aria-label="Back to Hextrail home"
            className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Hexagon aria-hidden="true" className="size-5" />
          </Link>
          <h1 className="font-heading text-xl font-bold leading-snug tracking-tight">
            Create your account
          </h1>
          <CardDescription>
            Start recording and inspecting AI agent traces locally.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignupForm next={safeNext(params.next)} />
        </CardContent>
      </Card>
    </div>
  );
}
