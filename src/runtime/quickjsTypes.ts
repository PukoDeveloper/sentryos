import type { QuickJSRuntime, QuickJSContext, QuickJSHandle, QuickJSDeferredPromise } from 'quickjs-emscripten';
import type { BaseProcessState } from './types';

type ResponseType = 'text' | 'json' | 'javascript';

type RuntimeTimer = {
    hostId: number | null;
    dueAt: number;
    remaining: number;
    schedule: (delay: number) => void;
};

type RuntimeProcess = BaseProcessState & {
    pid: number;
    runtime: QuickJSRuntime;
    context: QuickJSContext;
    moduleCache: Map<string, QuickJSHandle>;
    moduleSources: Map<string, { code: string; type: ResponseType } | null>;
    pendingPromises: Set<QuickJSDeferredPromise>;
    pendingSettlements: Array<() => void>;
    importsInjected?: boolean;
    timers: Set<number>;
    timerMap: Map<number, number>;
    timerCallbacks: Map<number, QuickJSHandle>;
    timerStates: Map<number, RuntimeTimer>;
    timerNextId: number;
    timerFreeIds?: number[];
};

export type { RuntimeProcess, RuntimeTimer, ResponseType };
