
type Result<DataT, ErrorT> = {
    success: boolean;
    data?: DataT;
    error?: ErrorT;
}

type EventBusError = 'PermissionDenied' | 'EventNotFound' | 'UnknownError';

type EventBusResult = {
    success: boolean;
    error?: EventBusError;
} & Result<any, EventBusError>;

type PermissionError = 'PermissionDenied' | 'InvalidPermission' | 'NotInitialized' | 'UnknownError';

type PermissionResult = {
    success: boolean;
    error?: PermissionError;
} & Result<any, PermissionError>;



type ProcessError =
    | 'PermissionDenied'
    | 'AppNotFound'
    | 'MaxInstancesReached'
    | 'ParentNotFound'
    | 'NotFound'
    | 'SuspendUnsupported'
    | 'ProcessNotReady'
    | 'ProcessBusy'
    | 'UnknownError';

type ProcessResult = {
    success: boolean;
    error?: ProcessError;
} & Result<number, ProcessError>;

export type {
    Result,
    EventBusResult,
    EventBusError,
    PermissionResult,
    PermissionError,
    ProcessError,
    ProcessResult,
}
