export enum ProgramExecutionStepping {
    SINGLE,
    CALL,
    RET,
    IRET,
    JMP,
    INT,
    TLB_CHANGE,
    PROCESS_EXIT,
    BREAKPOINT,
}

export const MAX_LOG_LINES: number = 1000;
