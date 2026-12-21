import { installInferenceNetworkBoundary } from './workerNetworkBoundary';

// This dependency must execute before importing the vendor runtime.
installInferenceNetworkBoundary(globalThis as unknown as Parameters<typeof installInferenceNetworkBoundary>[0]);
