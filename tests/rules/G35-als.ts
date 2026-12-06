// G35 support, copied from tests/known-red/W6-app-creator-management-plus8-als.ts (fix-sweep).
// Next's request storages need globalThis.AsyncLocalStorage at module load; imported first by the W6 app-creator-management-plus8 harness (copied from W5 app-actions-plus5).
import { AsyncLocalStorage } from "node:async_hooks";
(globalThis as any).AsyncLocalStorage ??= AsyncLocalStorage;
// tsconfig "jsx": "preserve" makes tsx emit classic React.createElement for app .tsx files rendered here.
import * as React from "react";
(globalThis as any).React ??= React;
