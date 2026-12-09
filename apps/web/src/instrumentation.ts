export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NODE_ENV !== "test"
  ) {
    const { startBackgroundSync } = await import(
      "@/lib/sync/background-sync"
    );
    startBackgroundSync();
  }
}
