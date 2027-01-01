// tests/e2e/_renderProbe.ts
// Issue #182 — a test-only React render-count probe: a minimal devtools-hook
// shim (the selection-start harness precedent) installed before the app
// boots. On every commit it walks the committed fiber tree and counts, by
// component name, the function/forwardRef/class fibers that actually RAN
// this commit — PerformedWork set on a fiber object that was not already
// the committed fiber last time (a bailed-out subtree keeps its old fiber
// objects, and with them their stale flags). Dev build only (names are
// minified in production).
import type { Page } from "@playwright/test";

export async function installRenderProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Fiber = {
      tag: number;
      type: unknown;
      flags: number;
      child: Fiber | null;
      sibling: Fiber | null;
    };
    const PERFORMED_WORK = 1;
    const counts = new Map<string, number>();
    let commits = 0;
    let previous = new WeakSet<Fiber>();
    const nameOf = (fiber: Fiber): string | null => {
      const type = fiber.type as
        { displayName?: string; name?: string; render?: { name?: string } } | null | undefined;
      if (!type) return null;
      // 0 function, 1 class, 15 simple memo; 11 forwardRef.
      if (fiber.tag === 0 || fiber.tag === 1 || fiber.tag === 15) {
        return type.displayName ?? type.name ?? null;
      }
      if (fiber.tag === 11) return type.displayName ?? type.render?.name ?? null;
      return null;
    };
    const w = window as unknown as Record<string, unknown>;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      checkDCE: () => {},
      onScheduleFiberRoot: () => {},
      onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
        commits++;
        const seen = new WeakSet<Fiber>();
        const stack: Fiber[] = [root.current];
        while (stack.length > 0) {
          const fiber = stack.pop()!;
          seen.add(fiber);
          if ((fiber.flags & PERFORMED_WORK) !== 0 && !previous.has(fiber)) {
            const name = nameOf(fiber);
            if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
          }
          if (fiber.sibling) stack.push(fiber.sibling);
          if (fiber.child) stack.push(fiber.child);
        }
        previous = seen;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
    w.__lemRenderProbe = {
      reset: () => {
        counts.clear();
        commits = 0;
      },
      read: () => ({ commits, counts: Object.fromEntries(counts) }),
    };
  });
}

export interface RenderProbeReading {
  commits: number;
  counts: Record<string, number>;
}

export async function resetRenderProbe(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as { __lemRenderProbe: { reset: () => void } }).__lemRenderProbe.reset(),
  );
}

export async function readRenderProbe(page: Page): Promise<RenderProbeReading> {
  return page.evaluate(() =>
    (
      window as unknown as { __lemRenderProbe: { read: () => RenderProbeReading } }
    ).__lemRenderProbe.read(),
  );
}
