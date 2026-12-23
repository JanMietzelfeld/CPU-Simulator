import { FLAGS as FLAGS } from "../functional_units/FLAGS";
import { RAM } from "../functional_units/RAM";
import { MemoryManagementUnit } from "./MemoryManagementUnit";
import { DoubleWord } from "../../../types/binary/DoubleWord";
import { ArithmeticLogicUnit } from "./ArithmeticLogicUnit";
import { InstructionOperand } from "../../../types/binary/InstructionOperand";
import { Instruction } from "../../../types/binary/Instruction";
import { Byte } from "../../../types/binary/Byte";
import { DevOperations } from "../../../types/enumerations/DevOperations";
import { PassthroughFilesystem } from "../os/PassthroughFilesystem";
import { InterruptNumbers } from "../../../types/enumerations/InterruptNumbers";
import { Timer } from "./Timer";
import { DebugLogger } from "../DebugLogger";
import { ExceptionError } from "../../../types/errors/ExceptionError";
import { REGISTER_COUNT, RegisterNumbers } from "../../../types/enumerations/RegisterNumbers";
import { PeriodicTimer } from "./PeriodicTimer";
import { PhysicalAddress } from "../../../types/binary/PhysicalAddress";
import { OpCode } from "../../../types/enumerations/OpCode";
import { DecodedOperandTypes } from "../../../types/enumerations/DecodedOperandTypes";
import { VirtualAddress } from "../../../types/binary/VirtualAddress";
import { Bit } from "../../../types/binary/Bit";
import { ProgramExecutionStepping } from "../../../types/enumerations/ProgramExecutionStepping";
import { BinaryIntructionLog, GUILogger } from "../GUILogger";
import { BreakpointError } from "../../../types/errors/BreakpointError";
import { EncodedOperandTypes } from "../../../types/enumerations/EncodedOperandTypes";

export enum RunStatus {
    Running,
    Halted
}

/**
 * This class represents a CPU core which is capable of executing InstructionSet.
 * @author Erik Burmester <erik.burmester@nextbeam.net>
 */
export class CPUCore {
    /**
     * This member is used as a flag and indicates, whether virtualization is enabled or not.
     */
    private _virtualizationEnabled: boolean;

    private readonly registers = new Uint32Array(REGISTER_COUNT);

        /**
     * Status register: stores some important status information.
     * @readonly
     */
    public readonly flags: FLAGS;

    /**
     * An execution unit which converts virtual memory address to phyiscal memory address if memory virtualization is enbaled.
     * @readonly
     */
    public readonly mmu: MemoryManagementUnit;

    /**
     * An exeuction unit which is capable of performing logical and arithmetical operations.
     * @readonly
     */
    public readonly alu: ArithmeticLogicUnit;

    private readonly interruptQueue: InterruptNumbers[] = [];

    /**
     *  The binary encoded type of the currently executed instruction.
     */
    private readonly _decodedInstruction: Instruction = new Instruction(OpCode.NOP, new InstructionOperand(), new InstructionOperand());
    
    public readonly fs: PassthroughFilesystem;

    public readonly timer: Timer;
    public readonly periodicTimer: PeriodicTimer;

    public readonly mainMemory: RAM;

    /**
     * This field stores a DebugLogger instance to log to the typescript console.
     */
    private readonly _debugLogger: DebugLogger;

    /**
     * This field stores a GUILogger instance to log to the log widget in the gui.
     */
    private readonly _guiLogger: GUILogger;

    /**
     * This field stores the program execution stepping.
     */
    public executionStepping: ProgramExecutionStepping;

    /**
     * This field is used to determine if the stop points should also be considered in kernel mode.
     * This field is set by the GUI.
     */
    public debugKernel: boolean;

    /**
     * This boolean is used to track if a program exited. It is used in combination with the ProgramExecutionStepping to determine if the simulator should halt.
     */
    private _programExited: boolean;

    /**
     * This record is used as lookup to determine if an OpCode is a breakpoint in the defined program stepping mode.
     */
    private readonly _haltConditions: Partial<Record<ProgramExecutionStepping, ReadonlySet<OpCode> | undefined>> = {
        [ProgramExecutionStepping.CALL]: new Set([OpCode.CALL]),
        [ProgramExecutionStepping.RET]: new Set([OpCode.RET]),
        [ProgramExecutionStepping.IRET]: new Set([OpCode.IRET]),
        [ProgramExecutionStepping.JMP]: new Set([OpCode.JA,OpCode.JAE,OpCode.JB,OpCode.JBE,OpCode.JE,
            OpCode.JG,OpCode.JGE,OpCode.JL,OpCode.JLE,OpCode.JMP,OpCode.JNE,OpCode.JNZ,OpCode.JZ]),
        [ProgramExecutionStepping.INT]: new Set([OpCode.INT]),
    };

    /**
     * This field stores a set of breakpoints to stop on, if the execution stepping mode is set to breakpoint.
     */
    private readonly _breakpoints: Set<PhysicalAddress> = new Set<PhysicalAddress>();

    /**
     * This field stores the current physical address of the instruction that is being executed.
     */
    private _currentPhysicalAddress: PhysicalAddress = PhysicalAddress.fromNumber(0);

    private _runStatus: RunStatus = RunStatus.Running;

    public MAX_INSTRUCTIONS_PER_CYCLE = 100_000;

    public executedInstructionsInCurrentCycle: number = 0;


    /**
     * Constructs an instance of a CPU core.
     * @param mainMemory The main memory of the system.
     * @param pathToOSFilesystem 
     */
    public constructor(mainMemory: RAM, pathToOSFilesystem: string, debugLogger: DebugLogger, guiLogger: GUILogger) {
        this._virtualizationEnabled = false;
        this.flags = new FLAGS();
        this.alu = new ArithmeticLogicUnit(this.flags);
        this.mainMemory = mainMemory;
        this.mmu = new MemoryManagementUnit(this);
        this.fs = new PassthroughFilesystem(pathToOSFilesystem);
        this.timer = new Timer(this);
        this.periodicTimer = new PeriodicTimer(this);
        this.executionStepping = ProgramExecutionStepping.SINGLE;
        this.debugKernel = true;
        this._programExited = false;
        this._debugLogger = debugLogger;
        this._guiLogger = guiLogger;
    }

    /**
     * This method enables virtualization for this core.
     * It disables the PTP and enables the GPTP register.
     */
    public enableVirtualization() {
        this._virtualizationEnabled = true;
        return;
    }

    /**
     * This method disables virtualization for this core.
     * It disables the GPTP and enables the PTP register.
     */
    public disableVirtualization() {
        this._virtualizationEnabled = false;
        return;
    }

    /**
     * This method checks whether virtualization is enabled for this core.
     * @returns True, if virtualization is enabled, false otherwise.
     */
    public virtualizationEnabled(): boolean {
        return this._virtualizationEnabled;
    }

    /**
     * This method performs a single user instruction cycle.
     */
    public cycle(): void {

        this.executedInstructionsInCurrentCycle = 0;

        do {
            if (this.interruptQueue.length !== 0 && this.flags.interrupt) {
                try {            
                    this.handleInterrupt(this.interruptQueue.shift()!);
                } catch(error) {
                    if (error instanceof BreakpointError) {
                        this._guiLogger.flush();
                        return;
                    }
                    
                    throw error;
                }
            }

            // run one internal cycle handling one instruction
            try {            
                this.fetch();
                this.decode();
                this.execute();
            } catch(error) {
                if (error instanceof ExceptionError) {
                    this.handleInterrupt(error.interruptNumber);
                } else {
                    if (!(error instanceof BreakpointError)) {
                       this.logToLogger("Simulation halted due to an internal error: " + this.errorToString(error));
                    }
                    this._guiLogger.flush();
                    this._runStatus = RunStatus.Halted;
                    return;
                }
            }

            const isInUserMode = this.flags.isInUserMode();

            // Check for breakpoints triggered by the current instruction
            if (isInUserMode || this.debugKernel) {
                let hitBreakpoint = false;

                switch (this.executionStepping) {
                    case ProgramExecutionStepping.PROCESS_EXIT:
                        hitBreakpoint = this._programExited;
                        this._programExited = false;
                        break;
                    case ProgramExecutionStepping.TLB_CHANGE:
                        hitBreakpoint = this.mmu.consumeTLBChangeState();
                        break;
                }

                if (hitBreakpoint) {
                    // Intruction will not be re-executed so count down the timers if in user mode
                    if (isInUserMode && this._runStatus === RunStatus.Running) {
                        this.timer.countDown();
                        this.periodicTimer.countDown();
                    }
                    this._guiLogger.flush();
                    return;
                }
            }
    

            // if in user mode count down the timers
            if (isInUserMode) {
                this.timer.countDown();
                this.periodicTimer.countDown();
            }

            // Failsafe to prevent infinite loop if no breakpoint exists
            this.executedInstructionsInCurrentCycle += isInUserMode || this.debugKernel ? 1 : 0;

        } while(this.executedInstructionsInCurrentCycle < this.MAX_INSTRUCTIONS_PER_CYCLE);

        this.logToLogger("Cycle limit reached. No breakpoint found for the selected stepping mode!");
        this._guiLogger.flush();
    }

    /**
     * Handle an Interrupt
     * @param number Interrupt number to handle
     */
    public handleInterrupt(number: InterruptNumbers): void
    {
        if (this.flags.interrupt === 0) {
            this._runStatus = RunStatus.Running;
            this.reset(); //A CPU exception while interrupt are disabled -> panic, reset system
            throw new Error("Kernel Panic");
        }

        if (ProgramExecutionStepping.INT === this.executionStepping && (this.debugKernel || this.flags.isInUserMode()) && this._runStatus === RunStatus.Running) {
            this.logToLogger("Interrupted: " + InterruptNumbers[number]);
            this._runStatus = RunStatus.Halted;
            this.interruptQueue.unshift(number);
            throw new BreakpointError();
        }

        const returnValue = this.registers[RegisterNumbers.EIP] as DoubleWord;

        this.int(new InstructionOperand(
            DecodedOperandTypes.IMMEDIATE,
            DoubleWord.fromNumber(number)
        ));

        this._runStatus = RunStatus.Running;

        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord;

        //Make sure the current instruction is re-executed
        // Overwrite the return address on the STACK.
        this.mmu.writeDoublewordTo(esp as VirtualAddress, returnValue, false);

        if (number === InterruptNumbers.PAGE_FAULT) {

            if (this.mmu.pageFaultAddress === undefined)
            {
                throw new Error("Page Fault happent but the MMU did not provide the address that failed");
            }
            // Write the "bad" address onto the interrupt STACK.
            esp = DoubleWord.fromNumber(esp - 4);
            this.registers[RegisterNumbers.ESP] = esp;
            this.mmu.writeDoublewordTo(esp, this.mmu.pageFaultAddress, false);
            this.mmu.pageFaultAddress = undefined;
        }
    }

    /**
     * This method fetches the next instruction from main memory and loads it into the EIR register.
     * The next instruction to be executed is determined by the content of the command pointer.
     * The command pointer always points to the instruction to be executed.
     */
    private fetch(): void {
        const eip = this.registers[RegisterNumbers.EIP] as DoubleWord;
        this._currentPhysicalAddress = this.mmu.translate(eip as VirtualAddress, false, true);
        this.registers[RegisterNumbers.EIR] = this.mainMemory.readDoublewordFrom(this._currentPhysicalAddress);
        this.registers[RegisterNumbers.EIP] = DoubleWord.fromNumber(eip + 4);
    }

    /**
     * This method decodes or analyses the instruction found in the EIR register and prepares execution.
     */
    private decode(): void {
        // Split instruction into its components.
        const eir = this.registers[RegisterNumbers.EIR] as DoubleWord;
        const encodedOpCode: Byte =  DoubleWord.getFirstByte(eir);
        
        if (!(encodedOpCode in OpCode)) {
            this._runStatus = RunStatus.Running;
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }

        // Decode instruction type.
        const encodedFirstOperandType: number =  DoubleWord.getBitRange(eir, 8, 12);
        const encodedSecondOperandType: number =  DoubleWord.getBitRange(eir, 12, 16);

        // Decode type of first operand.

        if (!(encodedFirstOperandType in EncodedOperandTypes)) {
            this._runStatus = RunStatus.Running;
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
   
        // Decode type of second operand.

        if (!(encodedSecondOperandType in EncodedOperandTypes)) {
            this._runStatus = RunStatus.Running;
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
   
        let eip = this.registers[RegisterNumbers.EIP] as DoubleWord;
        const resetPointer = DoubleWord.fromNumber(eip - 4);

        // Set decoded operand values on decoded instruction.
        this._decodedInstruction.instruction = encodedOpCode as OpCode;
        this._decodedInstruction.operand1.type = 
            DecodedOperandTypes.fromEncodedOperandTypes(encodedFirstOperandType as EncodedOperandTypes);
        this._decodedInstruction.operand2.type = 
            DecodedOperandTypes.fromEncodedOperandTypes(encodedSecondOperandType as EncodedOperandTypes);

        switch (encodedFirstOperandType as EncodedOperandTypes) {
            case EncodedOperandTypes.PADDING:
                eip = DoubleWord.fromNumber(eip + 4);
                break;
            case EncodedOperandTypes.IMMEDIATE:
            case EncodedOperandTypes.EXTERNAL_REGISTER_DIRECT:
            case EncodedOperandTypes.EXTERNAL_REGISTER_INDIRECT:
            case EncodedOperandTypes.MEMORY_ADDRESS:
                this._decodedInstruction.operand1.value = this.mmu.readDoublewordFrom(eip, true);
                eip = DoubleWord.fromNumber(eip + 4);
                break;
            case EncodedOperandTypes.REGISTER_DIRECT:
            case EncodedOperandTypes.REGISTER_INDIRECT:
            case EncodedOperandTypes.EMBEDDED_IMMEDIATE:
            case EncodedOperandTypes.EMBEDDED_MEMORY_ADDRESS:
                this._decodedInstruction.operand1.value = DoubleWord.getThirdByte(eir) as DoubleWord;
                break;
            default:
                break;
        }

        switch (encodedSecondOperandType as EncodedOperandTypes) {
            case EncodedOperandTypes.PADDING:
                eip = DoubleWord.fromNumber(eip + 4);
                break;
            case EncodedOperandTypes.IMMEDIATE:
            case EncodedOperandTypes.EXTERNAL_REGISTER_DIRECT:
            case EncodedOperandTypes.EXTERNAL_REGISTER_INDIRECT:
            case EncodedOperandTypes.MEMORY_ADDRESS:
                this.registers[RegisterNumbers.EIP] = eip;
                this._decodedInstruction.operand2.value = this.mmu.readDoublewordFrom(eip, true);
                eip = DoubleWord.fromNumber(eip + 4);
                break;
            case EncodedOperandTypes.REGISTER_DIRECT:
            case EncodedOperandTypes.REGISTER_INDIRECT:
            case EncodedOperandTypes.EMBEDDED_IMMEDIATE:
            case EncodedOperandTypes.EMBEDDED_MEMORY_ADDRESS:
                this._decodedInstruction.operand2.value = DoubleWord.getFourthByte(eir) as DoubleWord;
                break;
            default:
                break;
        }

        if (DebugLogger.logging && this._runStatus === RunStatus.Running) {
            const logText = this.getBinaryLog(this._decodedInstruction);
            this._debugLogger.push(logText);

            if (this.debugKernel || this.flags.isInUserMode()) {
                this._guiLogger.push(logText);
            }
        } else if ((this.debugKernel || this.flags.isInUserMode()) && this._runStatus === RunStatus.Running) {
            this._guiLogger.push(this.getBinaryLog(this._decodedInstruction));
        }
    

        // Check for breakpoints on the current instruction.
        if ((this.debugKernel || this.flags.isInUserMode()) && this._runStatus === RunStatus.Running) {
            switch (this.executionStepping) {
                case ProgramExecutionStepping.SINGLE:
                    this.registers[RegisterNumbers.EIP] = resetPointer;
                    throw new BreakpointError();
                case ProgramExecutionStepping.BREAKPOINT:
                    if (this._breakpoints.has(this._currentPhysicalAddress)) {
                        this.registers[RegisterNumbers.EIP] = resetPointer;
                        throw new BreakpointError();
                    }
                    break;
                default:
                    if (this._haltConditions[this.executionStepping]?.has(encodedOpCode as OpCode)) {
                        this.registers[RegisterNumbers.EIP] = resetPointer;
                        throw new BreakpointError();
                    }
                    break;
            }
        }
        
        this.registers[RegisterNumbers.EIP] = eip;
        this._runStatus = RunStatus.Running;
    }

    /**
     * This method executes the instruction found in the EIR register.
     */
    private execute(): void {
        const operation: OpCode = this._decodedInstruction.instruction;
        switch (operation) {
            case OpCode.NOT:
                this.not(this._decodedInstruction.operand1);
                break;
            case OpCode.AND:
                this.and(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.OR:
                this.or(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.XOR:
                this.xor(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.NEG:
                this.neg(this._decodedInstruction.operand1);
                break;
            case OpCode.ADD:
                this.add(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.ADC:
                this.adc(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.SUB:
                this.sub(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.SBB:
                this.sbb(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.MUL:
                this.mul(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.DIV:
                this.div(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.TEST:
                this.test(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.CMP:
                this.cmp(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.STI:
                this.sti();
                break;
            case OpCode.CLI:
                this.cli();
                break;
            case OpCode.CLC:
                this.clc();
                break;
            case OpCode.CMC:
                this.cmc();
                break;
            case OpCode.STC:
                this.stc();
                break;
            case OpCode.POPF:
                this.popf();
                break;
            case OpCode.PUSHF:
                this.pushf();
                break;
            case OpCode.POP:
                this.pop(this._decodedInstruction.operand1);
                break;
            case OpCode.PUSH:
                this.push(this._decodedInstruction.operand1);
                break;
            case OpCode.JMP:
                this.jmp(this._decodedInstruction.operand1);
                break;
            case OpCode.JE:
                this.je(this._decodedInstruction.operand1);
                break;
            case OpCode.JA:
                this.ja(this._decodedInstruction.operand1);
                break;
            case OpCode.JAE:
                this.jae(this._decodedInstruction.operand1);
                break;
            case OpCode.JB:
                this.jb(this._decodedInstruction.operand1);
                break;
            case OpCode.JBE:
                this.jbe(this._decodedInstruction.operand1);
                break;
            case OpCode.JG:
                this.jg(this._decodedInstruction.operand1);
                break;
            case OpCode.JL:
                this.jl(this._decodedInstruction.operand1);
                break;
            case OpCode.JGE:
                this.jge(this._decodedInstruction.operand1);
                break;
            case OpCode.JLE:
                this.jle(this._decodedInstruction.operand1);
                break;
            case OpCode.JNE:
                this.jne(this._decodedInstruction.operand1);
                break;
            case OpCode.JNZ:
                this.jnz(this._decodedInstruction.operand1);
                break;
            case OpCode.JZ:
                this.jz(this._decodedInstruction.operand1);
                break;
            case OpCode.LEA:
                this.lea(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.NOP:
                return;
            case OpCode.CALL:
                this.call(this._decodedInstruction.operand1);
                break;
            case OpCode.RET:
                this.ret();
                break;
            case OpCode.MOV:
                this.mov(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.INT:
                this.int(this._decodedInstruction.operand1);
                break;
            case OpCode.IRET:
                this.iret();
                break;
            case OpCode.SYSENTER:
                this.sysenter(this._decodedInstruction.operand1);
                break;
            case OpCode.SYSEXIT:
                this.sysexit();
                break;
            case OpCode.DEV:
                this.dev(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.SHL: // SHL = SAL
                this.shl(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.SHR:
                this.shr(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.SAR:
                this.sar(this._decodedInstruction.operand1, this._decodedInstruction.operand2);
                break;
            case OpCode.INVTLB:
                this.invtlb();
                break;
            default:
                // Call interrupt handler for Invalid Opcode.
                throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }

        if (DebugLogger.logging) {

            try {
                if (this.registers[RegisterNumbers.ESP] <= 0xFFFFFFFC) {
                    const physicalAddress: DoubleWord = this.mmu.translate(this.registers[RegisterNumbers.ESP] as VirtualAddress, false, false, true);
                    const value = this.mainMemory.readDoublewordFrom(physicalAddress);
                    this._debugLogger.push("Stack value: 0x" + value.toString(16));
                }
                else {
                    this._debugLogger.push("Stack empty");
                }
            }
            catch {
                this._debugLogger.push("Stack value: Not Mapped");
            }

            if (OpCode.CALL === operation || OpCode.INT === operation) {
                this._debugLogger.addIndentation();
            } else if (OpCode.RET === operation || OpCode.IRET === operation) {
                this._debugLogger.removeIndentation();
            }
        }
    }

    private getBinaryLog(instruction: Instruction): BinaryIntructionLog | string {
        const currentOperation = instruction.instruction;
        const operandCount = instruction.operandCount;
        if (operandCount === 0) {
            return [currentOperation, null, null];
        }

        const operand1 = instruction.operand1;

        if (operandCount === 1) {
            if (operand1.type === DecodedOperandTypes.IMMEDIATE) {
                return [currentOperation, [operand1.type, operand1.value], null];
            }  
            if (operand1.type === DecodedOperandTypes.REGISTER_DIRECT) {
                const register = this.readRegister(operand1.value);
                return [currentOperation, [operand1.type, [operand1.value, register]], null];
            }
            if (operand1.type === DecodedOperandTypes.REGISTER_INDIRECT) {
                const register = this.readRegister(operand1.value);
                const memoryValue = this.mmu.readDoublewordFrom(register, false);
                return [currentOperation, [operand1.type, [operand1.value, register, memoryValue]], null];
            }
            if (operand1.type === DecodedOperandTypes.MEMORY_ADDRESS) {
                const memoryAddress = this.mmu.readDoublewordFrom(operand1.value, false);
                return [currentOperation, [operand1.type, [operand1.value, memoryAddress]], null];
            }
        } else if (operandCount === 2) {
            const operand2 = instruction.operand2;

            let firstOperandValue: DoubleWord;

            if (operand1.type === DecodedOperandTypes.IMMEDIATE) {
                firstOperandValue = operand1.value;
            } else if (operand1.type === DecodedOperandTypes.REGISTER_DIRECT) {
                firstOperandValue = this.readRegister(operand1.value);
            } else if (operand1.type === DecodedOperandTypes.REGISTER_INDIRECT) {
                const register = this.readRegister(operand1.value);
                firstOperandValue = this.mmu.readDoublewordFrom(register, false);
            } else {
                firstOperandValue = this.mmu.readDoublewordFrom(operand1.value, false);
            }

            if (operand2.type === DecodedOperandTypes.IMMEDIATE) {
                return [currentOperation, [operand1.type, firstOperandValue], [operand2.type, operand2.value]];
            } else if (operand2.type === DecodedOperandTypes.REGISTER_DIRECT) {
                const register = this.readRegister(operand2.value);
                return [currentOperation, [operand1.type, firstOperandValue], [operand2.type, [operand2.value, register]]];
            } else if (operand2.type === DecodedOperandTypes.REGISTER_INDIRECT) {
                const register = this.readRegister(operand2.value);
                const memoryValue = this.mmu.readDoublewordFrom(register, false);
                return [currentOperation, [operand1.type, firstOperandValue], [operand2.type, [operand2.value, register, memoryValue]]];
            } else if (operand2.type === DecodedOperandTypes.MEMORY_ADDRESS) {
                const memoryAddress = this.mmu.readDoublewordFrom(operand2.value, false);
                return [currentOperation, [operand1.type, firstOperandValue], [operand2.type, [operand2.value, memoryAddress]]];
            }
        }

        return "Instruction could not be Decoded";
    }

    /*
     * -------------------- DEV / IO --------------------
     */

    /**
     * DEV instruction handles communication with the filesystem, console, and process API.
     * DEV COMMAND DATA
     * DEV operand_1                             operand_2
     *     12345678 12345678 12345678 12345678   12345678 12345678 12345678 12345678
     *     .........reserved......... command.   ...............data................
     * 
     * 
     * command:
     * 0    00000000 - io_seek (fd=op2, offset=stack, mode=stack) -> success=eax
     *          mode:   0 - Seek from current position
     *              1 - Seek from start of file
     *              2 - Seek from end of file
     * 1    00000001 - io_close (fd=op2)
     * 2    00000010 - io_read_buffer (fd=op2, buffer_ptr=stack, buffer_size=stack) -> bytes_read=eax
     * 3    00000011 - io_write_buffer (fd=op2, buffer_ptr=stack, buffer_size=stack) -> bytes_written=eax
     * 4    00000100 - file_create (filename_ptr=op2)
     * 5    00000101 - file_delete (filename_ptr=op2) -> success=eax
     * 6    00000110 - file_open (filename_ptr=op2) -> fd=eax
     * 7    00000111 - file_stat (filename_ptr=op2) -> file_length=eax
     * 8    00001000 - console_print_number(number=op2)
     * 9    00001001 - console_read_number() -> number=eax, error=ebx
     * 10   00001010 - process_create(filename_ptr=op2) -> process_id=eax
     * 11   00001011 - process_exit ()
     * 12   00001100 - process_yield ()
     * 
     * 
     * file descriptor (fd):
     * fd = 0   -> console
     * fd > 0   -> filesystem file descriptors

     * @param command 
     * @param data Command-dependend
     * @throws {ExceptionError} If an exception was generated
     * @author Laurin Gehlenborg
     */
    private dev(command: InstructionOperand, data: InstructionOperand): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        const operand1: DoubleWord = this.readOperandValue(command);
        const operand2: DoubleWord = this.readOperandValue(data);

        let filename: string;
        switch (operand1) {
            case DevOperations.IO_SEEK: { // 00000000 - io_seek (fd=op2, offset=stack, mode=stack) -> success=eax
                const seekMode = this.internal_pop();
                const seekOffset = this.internal_pop();
                const seek_result = this.fs.io_seek(operand2, seekOffset, seekMode);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(seek_result);
                break;
            }
            case DevOperations.IO_CLOSE: {
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.fs.io_close(operand2));
                break;
            }
            case DevOperations.IO_READ_BUFFER: {// 00000010 - io_read_buffer (fd=op2, buffer=stack, b_size=stack) -> bytes_read=eax
                const bufferAddress = this.internal_pop();
                const bufferSize = this.internal_pop();
                const buffer = new DataView(new ArrayBuffer(bufferSize));
                const bytesRead = this.fs.io_read_buffer(operand2, buffer, bufferSize);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(bytesRead);

                const doubleWordbytesRead = bytesRead - (bytesRead % 4);


                if (this.mmu.isMemoryVirtualizationEnabled()) {
                    if (bytesRead > 0) {

                        for (let index = 0; index < doubleWordbytesRead; index += 4) {
                            this.mmu.writeDoublewordTo(VirtualAddress.fromNumber(bufferAddress + index), buffer.getUint32(index) as DoubleWord, false);
                        }

                        for (let index = 0; index < bytesRead % 4; index++) {
                            this.mmu.writeByteTo(VirtualAddress.fromNumber(bufferAddress + index), buffer.getUint8(index) as Byte);
                        }
                    }
                } else {
                    if (bytesRead > 0) {

                        for (let index = 0; index < doubleWordbytesRead; index += 4) {
                            this.mainMemory.writeDoubleWordTo(PhysicalAddress.fromNumber(bufferAddress + index), buffer.getUint32(index) as DoubleWord);
                        }

                        for (let index = 0; index < bytesRead % 4; index++) {
                            this.mainMemory.writeByteTo(PhysicalAddress.fromNumber(bufferAddress + index), buffer.getUint8(index) as Byte);
                        }
                    }
                }
                
                break;
            }
            case DevOperations.IO_WRITE_BUFFER: {// 00000011 - io_write_buffer (fd=op2, buffer=stack, b_size=stack) -> bytes_written=eax
                const writeBufferAddress = this.internal_pop();
                const writeBufferSize = this.internal_pop();
                const writeBuffer = new DataView(new ArrayBuffer(writeBufferSize));

                const doubleWordBufferSize = writeBufferSize - (writeBufferSize % 4);

                if (this.mmu.isMemoryVirtualizationEnabled()) {
                    for (let index = 0; index < doubleWordBufferSize; index += 4) {
                        const doubleWord = this.mmu.readDoublewordFrom(VirtualAddress.fromNumber(writeBufferAddress + index), false)
                        writeBuffer.setUint32(index, doubleWord);
                    }

                    for (let index = 0; index < writeBufferSize % 4; index++) {
                        const byte = this.mmu.readByteFrom(VirtualAddress.fromNumber(writeBufferAddress + index))
                        writeBuffer.setUint8(index, byte);
                    }
                } else {
                    for (let index = 0; index < doubleWordBufferSize; index += 4) {
                        const doubleWord = this.mainMemory.readDoublewordFrom(PhysicalAddress.fromNumber(writeBufferAddress + index))
                        writeBuffer.setUint32(index, doubleWord);
                    }

                    for (let index = 0; index < writeBufferSize % 4; index++) {
                        const byte = this.mainMemory.readByteFrom(PhysicalAddress.fromNumber(writeBufferAddress + index))
                        writeBuffer.setUint8(index, byte);
                    }
                }

                const bytesWritten = this.fs.io_write_buffer(operand2, writeBuffer, writeBufferSize);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(bytesWritten);
                break;
            }
            case DevOperations.FILE_CREATE: { // 00000100 - file_create (filename_ptr=op2)
                filename = this.loadZeroTerminatedASCIIStringFromMemory(operand2);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.fs.file_create(filename));
                break;
            }
            case DevOperations.FILE_DELETE: {// 00000101 file_delete (filename_ptr=op2) -> success=eax
                filename = this.loadZeroTerminatedASCIIStringFromMemory(operand2);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.fs.file_delete(filename));
                break;
            }
            case DevOperations.FILE_OPEN:{ // 00000110 - file_open (filename_ptr=op2) -> fd=eax
                // load the filename from the given address
                filename = this.loadZeroTerminatedASCIIStringFromMemory(operand2);
                const fd: number = this.fs.file_open(filename);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(fd);
                break;
            }
            case DevOperations.FILE_STAT: {// 00000111 - file_stat (filename_ptr=op2) -> file_length=eax
                filename = this.loadZeroTerminatedASCIIStringFromMemory(operand2);
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.fs.file_stat(filename));
                break;
            }
            case DevOperations.CONSOLE_PRINT_NUMBER:{ // 00001000 - console_print_number(number=op2)
                this.fs.console_print_number(operand2);
                break;
            }
            case DevOperations.CONSOLE_READ_NUMBER: {//  00001001 - console_read_number() -> number=eax, error=ebx
                const [num, err] = this.fs.console_read_number();
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(num);
                this.registers[RegisterNumbers.EBX] = DoubleWord.fromNumber(err);
                break;
            }
            case DevOperations.CPU_IS_MEMORY_VIRTUALIZATION_ENABLED: {//  00001010 isMemoryVirtualizationEnabled()
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.mmu.isMemoryVirtualizationEnabled());
                break;
            }
            case DevOperations.CPU_ENABLE_MEMORY_VIRTUALIZATION: {//  00001011 enableMemoryVirtualization()
                this.mmu.enableMemoryVirtualization();
                break;
            }
            case DevOperations.CPU_DISABLE_MEMORY_VIRTUALIZATION:{ //  00001100 disableMemoryVirtualization()
                this.mmu.disableMemoryVirtualization();
                break;
            }
            case DevOperations.TIMER_GET_FINISHED:{ //  00001101 getReadyID() -> id=eax
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.timer.getReadyID());
                break;
            }
            case DevOperations.TIMER_SET:{ //  00001110 addTimer()
                const timeValue = this.internal_pop();
                this.timer.addTimer(operand2, timeValue);
                break;
            }
            case DevOperations.PERIODIC_TIMER_SET:{ //  0001111 setupTimer(time_value=op2)
                this.periodicTimer.setupTimer(operand2);
                break;
            }
            case DevOperations.CONSOLE_BUFFER_STATUS:{
                this.registers[RegisterNumbers.EAX] = DoubleWord.fromNumber(this.fs.getStdinBufferNumberCount());
                this.registers[RegisterNumbers.EBX] = DoubleWord.fromNumber(this.fs.getStdinBufferStringCount());
                break;
            }
            case DevOperations.FRAME_MAP_SIGNAL:{
                const processId: DoubleWord = this.internal_pop();
                const framePhysicalAddress: PhysicalAddress = this.internal_pop() as PhysicalAddress;
                const virtualAddress: VirtualAddress = this.internal_pop() as VirtualAddress;
                this.mmu.insertReverseMemoryMapping(framePhysicalAddress, virtualAddress, processId);
                break;
            }
            case DevOperations.FRAME_UNMAP_SIGNAL:{
                const processId: DoubleWord = this.internal_pop();
                const framePhysicalAddress: PhysicalAddress = this.internal_pop() as PhysicalAddress;
                const virtualAddress: VirtualAddress = this.internal_pop() as VirtualAddress;
                this.mmu.insertReverseMemoryMapping(framePhysicalAddress, virtualAddress, processId);
                break;
            }
            case DevOperations.PERFORMANCE_TIMER_START:{
                this.performanceTimerStart(operand2);
                break;
            }
            case DevOperations.PERFORMANCE_TIMER_STOP:{
                this.performanceTimerStop(operand2);
                break;
            }
            case DevOperations.PROGRAM_EXIT_SIGNAL:{
                this._programExited = true;
                break;
            }
            default:{
                throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
            }
        }
    }

    /**
     * This method starts a simple timer for OS performance measurements in form oof
     * execution time.
     * The method can be called from the simulator itself as well.
     * @param id The id of the timer.
     */
    public performanceTimerStart(id: number): void {
        console.time("Timer id: " + id);
    }

    /**
     * This method stops a simple timer for OS performance measurements in form oof
     * execution time.
     * The method can be called from the simulator itself as well.
     * @param id The id of the timer.
     */
    public performanceTimerStop(id: number): void {
        console.timeEnd("Timer id: " + id);
    }

    /*
     * -------------------- Arithmetic operations --------------------
     */

    /**
     * This method is a proxy for the ADD operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private add(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);
       
        // Perform the ADD operation.
        const result: DoubleWord = this.alu.add(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the ADC operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private adc(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the ADC operation.
        const result: DoubleWord = this.alu.adc(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the SUB operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private sub(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the SUB operation.
        const result: DoubleWord = this.alu.sub(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the SBB operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private sbb(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the SBB operation.
        const result: DoubleWord = this.alu.sbb(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the SHL operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private shl(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the ADD operation.
        const result: DoubleWord = this.alu.shl(secondOperandsValue, firstOperandsValue as DoubleWord.BitCount);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the SHR operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private shr(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the ADD operation.
        const result: DoubleWord = this.alu.shr(secondOperandsValue, firstOperandsValue as DoubleWord.BitCount);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the SAR operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private sar(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the ADD operation.
        const result: DoubleWord = this.alu.sar(secondOperandsValue, firstOperandsValue as DoubleWord.BitCount);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the MUL operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private mul(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the MUL operation
        const result: DoubleWord = this.alu.imul(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the DIV operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private div(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the DIV operation.
        const result = this.alu.idiv(secondOperandsValue, firstOperandsValue);
 
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /*
     * -------------------- Logical operations --------------------
     */

    /**
     * This method is a proxy for the NEG operation provided by the ALU.
     * It takes a binary value from the location defined by the given operand to perfom the computation on.
     * The result is written to the location defined by the operand.
     * @param target An operand used as an argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private neg(target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const operandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the NEG operation
        const result: DoubleWord = this.alu.neg(operandsValue);
        // Write the result to the location defined by the operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the AND operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private and(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the AND operation.
        const result: DoubleWord = this.alu.and(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the OR operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private or(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the OR operation.
        const result: DoubleWord = this.alu.or(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the OR operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The result is written to the location defined by the second operand.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private xor(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the XOR operation.
        const result: DoubleWord = this.alu.xor(secondOperandsValue, firstOperandsValue);
        // Write the result to the location defined by the second operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the NOT operation provided by the ALU.
     * It takes a binary value from the location defined by the given operand to perfom the computation on.
     * The result is written to the location defined by the operand.
     * @param target An operand used as an argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private not(target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const operandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the NOT operation
        const result: DoubleWord = this.alu.not(operandsValue);
        // Write the result to the location defined by the operand.
        this.writeOperandValue(target, result);
    }

    /**
     * This method is a proxy for the CMP operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The operation leaves both operands intact.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private cmp(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the CMP operation
        this.alu.cmp(firstOperandsValue, secondOperandsValue);
        // Both operands are read-only, so no need to write the result back.
    }

    /**
     * This method is a proxy for the TEST operation provided by the ALU.
     * It takes two binary values from the locations defined by the given operands to perfom the computation on.
     * The operation leaves both operands intact.
     * @param source An operand used as the first argument for the operation.
     * @param target An operand used as the second argument for the operation and to write the result to.
     * @throws {ExceptionError} If an exception was generated
     */
    private test(source: InstructionOperand, target: InstructionOperand): void {
        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        const secondOperandsValue: DoubleWord = this.readOperandValue(target);

        // Perform the TEST operation.
        this.alu.test(secondOperandsValue, firstOperandsValue);
        // Both operands are read-only, so no need to write the result back.
    }

    /*
     * -------------------- Control flow operations --------------------
     */

    /**
     * This method performs a jump. The jump is performed immediately and unconditionally.
     * This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address. This operation is an alias for the JZ operation.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     */
    private jmp(target: InstructionOperand): void {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        // Load the given virtual address into the instruction pointer in order to perform the jump.
        this.registers[RegisterNumbers.EIP] = target.value;
        // The jump is automatically performed by the instruction fetcher. There is no need to return something.
    }    

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the zero flag is set to (1)_2. This is the
     * case if the last comparison of two binary values resulted in a binary zero. 
     * This result in turn means that the first compared value was equal to the second. 
     * This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address. This operation is an alias for the JE operation.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jz(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        // Check if the zero flag is set to (1)_2.
        if (this.flags.zero === 1) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the zero flag is set to (1)_2. This is the
     * case if the last comparison of two binary values resulted in a binary zero. 
     * This result in turn means that the first compared value was equal to the second. 
     * This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address. This operation is an alias for the JZ operation.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private je(target: InstructionOperand): boolean {
        // This operation is an alias for the JZ operation.
        return this.jz(target);
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the zero flag is set to (0)_2. This is the
     * case if the last comparison of two binary values resulted in a binary value other than the binary zero. 
     * This result in turn means that the first compared value was greater or smaller than the second. 
     * This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address. This operation is an alias for the JNE operation.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jnz(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        // Check if the zero flag is cleared to (0)_2.
        if (this.flags.zero === 0) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the zero flag is set to (0)_2. This is the
     * case if the last comparison of two binary values resulted in a binary value other than the binary zero. 
     * This result in turn means that the first compared value was greater or smaller than the second. 
     * This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address. This operation is an alias for the JNZ operation.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jne(target: InstructionOperand): boolean {
        // This operation is an alias for the JNZ operation.
        return this.jnz(target);
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the carry and zero flag
     * is 0.  This result in turn means that the first 
     * compared value was above the second. This method takes a binary value from the location defined 
     * by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private ja(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The carry flag is cleared to (0)_2
         *      2. The zero flag is cleared to (0)_2
         */
        if (this.flags.carry === 0 && this.flags.zero === 0) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the carry flag
     * is 0.  This result in turn means that the first 
     * compared value was above or equal to the second. This method takes a binary value from the location defined 
     * by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jae(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The carry flag is cleared to (0)_2
         */
        if (this.flags.carry === 0) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the carry flag
     * is 1.  This result in turn means that the first 
     * compared value was below the second. This method takes a binary value from the location defined 
     * by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jb(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The carry flag is set to (1)_2
         */
        if (this.flags.carry === 1) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the carry flag
     * is 1.  This result in turn means that the first 
     * compared value was below or equal to the second. This method takes a binary value from the location defined 
     * by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jbe(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The carry flag is set to (1)_2
         *      2. The zero flag is set to (1)_2
         */
        if (this.flags.carry === 1 && this.flags.zero === 1) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the overflow and sign flags 
     * have identical values, while the zero flag is cleared to (0)_2. This is the case if the last comparison 
     * of two binary values resulted in a positive binary value. This result in turn means that the first 
     * compared value was greater than the second. This method takes a binary value from the location defined 
     * by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jg(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The zero flag is cleared to (0)_2
         *      2. The values of the overflow and sign flags are identical. 
         */
        if (this.flags.zero === 0 && this.flags.overflow === this.flags.sign) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the overflow and sign flags 
     * have identical values. This is the case if the last comparison of two binary values resulted in a 
     * binary zero or a positive binary value. This result in turn means that the first compared value was 
     * equal to or greater than the second. This method takes a binary value from the location defined by the 
     * specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jge(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        // Check if the values of the overflow and sign flags are identical.
        if (this.flags.sign === this.flags.overflow) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the overflow and sign flags 
     * have different values. This is the case if the last comparison of two binary values resulted in a 
     * negative binary result. This result in turn means that the first compared value was smaller than the 
     * second. This method takes a binary value from the location defined by the specified operand. 
     * The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jl(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        // Check if the values of the overflow and sign flags are not identical.
        if (this.flags.sign !== this.flags.overflow) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /**
     * This method performs a conditional jump. This means that the jump is only executed if a certain 
     * condition is met. In this case, the jump is only executed if the overflow and sign flags 
     * have different values, while the zero flag is set to (1)_2. This is the case if the last comparison 
     * of two binary values resulted in a binary zero or a negative binary value. This result in turn means 
     * that the first compared value was equal to or smaller than the second. This method takes a binary value 
     * from the location defined by the specified operand. The binary value is interpreted as a virtual address.
     * @param target An operand used as an argument for the operation.
     * @throws {ExceptionError} If an exception was generated
     * @returns True, if a jump was performed, false otherwise.
     */
    private jle(target: InstructionOperand): boolean {
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);
        /*
         * Check if: 
         *      1. The zero flag is set to (1)_2
         *      2. The values of the overflow and sign flags are not identical. 
         */
        if (this.flags.zero === 1 && this.flags.sign !== this.flags.overflow) {
            // Load the given virtual address into the instruction pointer in order to perform the jump.
            this.registers[RegisterNumbers.EIP] = target.value;
            return true;
        }
        return false;
    }

    /*
     * -------------------- Data transfer operations -------------------- 
     */

    /**
     * This method copies a binary value from a location defined by the first operand to a location defined by the second operand.
     * The source operand can be of type IMMEDIATE, MEMORY_ADDRESS or REGISTER. The target operand can be of type MEMORY_ADDRESS or REGISTER.
     * @param source The first operand which defines the value to copy and the location to copy this value from.
     * @param target The second operand which defines the value to copy and the location to copy this value from.
     * @throws {ExceptionError} If an exception was generated
     */
    private mov(source: InstructionOperand, target: InstructionOperand): void {

        // Define variables to write the operands values to.        
        const firstOperandsValue: DoubleWord = this.readOperandValue(source);
        this.writeOperandValue(target, firstOperandsValue, ~(DecodedOperandTypes.IMMEDIATE | (DecodedOperandTypes.MEMORY_ADDRESS & source.type)));
    }

    /**
     * This method copies a the (virtual) memory address from a location defined by the first operand to a location defined by the second operand.
     * The source operand can be of type MEMORY_ADDRESS or REGISTER_INDIRECT. The target operand can be of type MEMORY_ADDRESS or REGISTER.
     * @param source The first operand which defines the (virtual) memory address to copy.
     * @param target The second operand which defines the value to copy and the location to copy this value from.
     * @throws {ExceptionError} If an exception was generated
     */
    private lea(source: InstructionOperand, target: InstructionOperand): void {
        this.checkOperandType(source, DecodedOperandTypes.MEMORY_ADDRESS | DecodedOperandTypes.REGISTER_INDIRECT);

        let address: DoubleWord = DoubleWord.ZERO;

        if (source.type === DecodedOperandTypes.REGISTER_INDIRECT) {
            address = this.readRegister(source.value as RegisterNumbers);
        } else if (source.type === DecodedOperandTypes.MEMORY_ADDRESS) {
            address = source.value;
        }

        this.writeOperandValue(target, address, ~(DecodedOperandTypes.IMMEDIATE | (DecodedOperandTypes.MEMORY_ADDRESS & source.type)));
    }

    /*
     * -------------------- FLAG operations -------------------- 
     */

    /**
     * This method clears the carry flag.
     */
    private clc(): void {
        this.flags.clearCarry();
    }

    /**
     * This method complements the carry flag.
     * If the carry flag is set, it is cleared. If the carry flag is cleared, it is set.
     */
    private cmc(): void {
        this.flags.setCarryBit(Bit.invert(this.flags.carry));
    }

    /**
     * This method sets the carry flag.
     */
    private stc(): void {
        this.flags.setCarry();
    }

    /**
     * This method clears the interrupt flag.
     * The CPU will ignore all software interrupts to occur.
     * @throws {ExceptionError} If an exception was generated
     */
    private cli(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        this.flags.clearInterrupt();
    }

    /**
     * This method sets the interrupt flag.
     * This enables the CPU to handle software interrupts.
     */
    private sti(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        this.flags.setInterrupt();
    }

    /*
     * -------------------- Stack operations -------------------- 
     */

    /**
     * This method pushes the contents of the EFLAGS register onto the STACK.
     * @throws {ExceptionError} If an exception was generated
     */
    private pushf(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        
        // Allocate 4 bytes on STACK by decrementing the value in ESP.
        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        esp = DoubleWord.fromNumber(esp - 4);
        this.registers[RegisterNumbers.ESP] = esp;
        // Write contents of flags register on STACK.
        this.mmu.writeDoublewordTo(esp, DoubleWord.fromNumber(this.flags.content), false);
    }

    /**
     * This method reads the contents of the EFLAGS register from the STACK into the EFLAGS register.
     * The STACK pointer is incremented by 1 (byte/address) after the operation and the used memory gets deallocated.
     * @throws {ExceptionError} If an exception was generated
     */
    private popf(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        // Read contents of flags register from STACK into flags register.
        const esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        const content = this.mmu.readDoublewordFrom(esp, false);
        // Deallocate four bytes from STACK by incrementing the value in ESP.
        this.registers[RegisterNumbers.ESP] = DoubleWord.fromNumber(esp + 4);

        this.flags.content = DoubleWord.getFourthByte(content);
    }

    /**
     * This method copies a doubleword sized binary value from the STACK to the target defined by the given operand.
     * The STACK pointer is incremented by four (bytes/addresses), which deallocates memory for a doubleword.
     * @param target This operand defines where to put the red binary value from the STACK to.
     * @throws {ExceptionError} If an exception was generated
     */
    public pop(target: InstructionOperand): void {

        // Read the binary value from the STACK.
        const esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        const value: DoubleWord = this.mmu.readDoublewordFrom(esp, false);

        this.writeOperandValue(target, value);
        // Deallocate one doubleword from STACK by incrementing the value in ESP.
        this.registers[RegisterNumbers.ESP] = DoubleWord.fromNumber(esp + 4);
    }

    /**
     * This method copies a doubleword sized binary value defined by the given operand onto the STACK.
     * Therefore the stack pointer is decremented by 4 (bytes/addresses), which allocates memory for a doubleword on the STACK.
     * @param source This operand defines from where to copy the binary value.
     * @throws {ExceptionError} If an exception was generated
     */
    public push(source: InstructionOperand): void {
        const value: DoubleWord = this.readOperandValue(source);

        // Allocate one doubleword (4 byte) on STACK by decrementing ESP.
        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        esp = DoubleWord.fromNumber(esp - 4);
        this.registers[RegisterNumbers.ESP] = esp;

        // Write the value to the STACK.
        this.mmu.writeDoublewordTo(esp, value, false);
    }

    /*
     * -------------------- Subroutine operations -------------------- 
     */

    /**
     * This method performs a procedure call. It performs a jump to the (virtual) memory address defined by the given operand. 
     * The (virtual) memory address should be the base address of the subroutine to call. Before transfering control to the callee,
     * this method writes a return address onto the STACK. Afterwards the (virtual) address gets loaded into the instruction pointer 
     * (EIP) register and control is transfered to the callee (targeted subroutine).
     * @param target This operand defines the (virtual) base address of the subroutine to call.
     * @throws {ExceptionError} If an exception was generated
     */
    private call(target: InstructionOperand): void {
        
        this.checkOperandType(target, ~DecodedOperandTypes.IMMEDIATE);

        /*
         * Before calling a subroutine, the caller needs to push the return address onto the STACK.
         * The return address is necessary to hand over control to the caller again after the subroutine 
         * has finished. The return address is an alias for the address of the instruction following the 
         * CALL instruction. Therefore, one doubleword ((4)_10 byte) needs to be allocated on the STACK 
         * by decrementing ESP first.
         */
        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        esp = DoubleWord.fromNumber(esp - 4);
        this.registers[RegisterNumbers.ESP] = esp;
        /*
         * The instruction following the CALL instruction is located at EIP (currently pointing at
         * the CALL instruction) plus (12)_10 ((3)_10 * (4)_10 byte per instruction).
         */
        const returnAddress: DoubleWord = DoubleWord.fromNumber(this.registers[RegisterNumbers.EIP]);

        // Write the return address to the STACK.
        this.mmu.writeDoublewordTo(esp, returnAddress, false);

        // Transfer control to the subroutine by loading the subroutines base address into EIP register.
        if (target.type === DecodedOperandTypes.MEMORY_ADDRESS) {
            this.registers[RegisterNumbers.EIP] = target.value;
        } else {
            this.registers[RegisterNumbers.EIP] = this.readRegister(target.value as RegisterNumbers);
        }
    }

    /**
     * This method returns from a subroutine. It reads the return address from the STACK and transfers
     * control to the caller, by loading the return address into the instruction pointer (EIP) register.
     * @throws {ExceptionError} If an exception was generated
     */
    private ret(): void {
        // Read the return address from the STACK.
        const esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        this.registers[RegisterNumbers.EIP] = this.mmu.readDoublewordFrom(esp, false);
        this.registers[RegisterNumbers.ESP] = DoubleWord.fromNumber(esp + 4);
    }

    /*
     * -------------------- Interrupt operations -------------------- 
     */

    /**
     * This method triggers a software interrupt by calling an interrupt handler. The operating system stores the 
     * interrupt handlers in a list located in a restricted area of the main memory. This erea is only accessable in kernel mode. 
     * Each interrupt handler is identified by a unique number or index. This method performs a jump to the physical memory address 
     * of the interrupt handler, which is computed by adding the interrupt handlers number to the interrupt tables base address.
     * This base address is stored in the interrupt table pointer (ITP) register. Before transfering control to the interrupt handler,
     * the current EFLAGS are saved on the STACK. In order to do so, this method enters kernel mode. To prevent the handler from beeing
     * interrupted, the interrupt flag is cleared as well. Afterwards the handler is called. 
     * The call follows the same rules as a normal function call.
     * @param target The interrupt handlers number.
     * @throws {ExceptionError} If an exception was generated
     */
    public int(target: InstructionOperand): void {
        
        this.checkOperandType(target, DecodedOperandTypes.IMMEDIATE);

        // Only allow INT for interrupt index 0 to 255
        if (0 > target.value || 255 < target.value) {
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }

        if ((this.debugKernel || this.flags.isInUserMode()) && this._runStatus === RunStatus.Running)
        {
            this.logToLogger("Interrupted: " + InterruptNumbers[target.value]);
        }

        const eflagsValue = this.flags.content as DoubleWord;
        // Switch to kernel mode.
        this.flags.enterKernelMode();
        this.flags.clearInterrupt();

        // Switch to the interrupt stack
        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        const stackPointer = esp;
        
        // Write the user stack address to the interrupt STACK.
        esp = DoubleWord.fromNumber(DoubleWord.ZERO - 4);
        this.registers[RegisterNumbers.ESP] = esp;
        this.mmu.writeDoublewordTo(esp, stackPointer, false);

        // Push the current EFLAGS onto the STACK to save them for later.
        esp = DoubleWord.fromNumber(esp - 4);
        this.registers[RegisterNumbers.ESP] = esp;
        this.mmu.writeDoublewordTo(esp, eflagsValue, false);
  
        // Add the number of the interrupt handler to the interrupt tables base address, which is stored in the ITP register.
        const interruptHandlerTableEntry: VirtualAddress = VirtualAddress.fromNumber(this.registers[RegisterNumbers.ITP] + target.value*4);
        // Load interrupt handler address
        const interruptHandler = this.mmu.readDoublewordFrom(interruptHandlerTableEntry, false);
        /*
         * Before calling a subroutine, the caller needs to push the return address onto the STACK.
         * The return address is necessary to hand over control to the caller again after the subroutine 
         * has finished. The return address is an alias for the address of the instruction following the 
         * CALL instruction. Therefore, one doubleword ((4)_10 byte) needs to be allocated on the STACK 
         * by decrementing ESP first.
         */
        esp = DoubleWord.fromNumber(esp - 4);
        this.registers[RegisterNumbers.ESP] = esp;
        /*
         * The instruction following the CALL instruction is located at EIP (currently pointing at
         * the CALL instruction) plus (12)_10 ((3)_10 * (4)_10 byte per instruction).
         */
        // Write the return address to the STACK.
        this.mmu.writeDoublewordTo(esp, this.registers[RegisterNumbers.EIP] as DoubleWord, false);
        // Jump into subroutine at the interrupt handlers address.
        this.registers[RegisterNumbers.EIP] = interruptHandler;
    }

    /**
     * This method returns from an interrupt handler triggered by a software interrupt. It reads the return address from the STACK
     * and transfers control back to the interrupted process. Additionally, the EFLAGS gets restored from the STACK, the interrupt flag
     * is cleared and the CPU switches back to user mode.
     * @throws {ExceptionError} If the CPU is not in kernel mode when this mehtod is called.
     */
    public iret(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        // Return from the interrupt handler by calling the RET operation.
        this.ret();
        // Restore the old EFLAGS contents from the STACK.
        let esp = this.registers[RegisterNumbers.ESP] as DoubleWord
        const eflagsValue = this.mmu.readDoublewordFrom(esp, false);
        esp = DoubleWord.fromNumber(esp + 4);
        this.registers[RegisterNumbers.ESP] = esp;

        // Restore the old STACK value.
        esp = this.mmu.readDoublewordFrom(esp, false);
        this.registers[RegisterNumbers.ESP] = esp;

        this.flags.content = DoubleWord.getFourthByte(eflagsValue);

        if (this.flags.isInUserMode())
        {
            this.logToLogger("Interrupt Handler Finished");
        }
    }

    /*
     * -------------------- System operations -------------------- 
     */

    /**
     * This method performs a call to a systems subroutine. It performs a jump to the physical memory address defined by the given operand. 
     * The physical memory address should be the base address of the subroutine to call. Before transfering control to the callee,
     * this method writes a return address onto the STACK. Afterwards the physical address gets loaded into the instruction pointer 
     * (EIP) register and control is transfered to the callee (targeted subroutine). As all systems subroutines reside in a restricted 
     * erea of the main memory, this method needs to enter the kernel mode. In order to ensure, this subroutine can not be interrupted,
     * the interrupt flag is cleared. The current content of the EFLAGS register is written onto the STACK.
     * @param target This operand defines the physical base address of the systems subroutine to call.
     * @throws {ExceptionError} If an exception was generated
     */
    private sysenter(target: InstructionOperand): void {
        // Create a variable to store the (virtual) address of the systems subroutine.
        const systemSubroutineAddress: DoubleWord = this.readOperandValue(target, ~DecodedOperandTypes.IMMEDIATE);
        // Switch to kernel mode.
        this.flags.enterKernelMode();
        // Push the current EFLAGS onto the STACK.
        this.pushf();
        // Disable software interrupts by clearing the interrupt flag.
        this.flags.clearInterrupt();
        // Call the systems subroutine.
        this.call(new InstructionOperand(DecodedOperandTypes.MEMORY_ADDRESS, systemSubroutineAddress));
    }   

    /**
     * This method returns from a systems subroutine. It reads the return address from the STACK
     * and transfers control back to the caller. Additionally, the EFLAGS gets restored from the STACK, the interrupt flag
     * is cleared and the CPU switches back to user mode.
     * @throws {ExceptionError} If an exception was generated
     */
    private sysexit(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        // Return from the systems subroutine by calling the RET operation.
        this.ret();
        // Enable software interrupts by setting the interrupt flag.
        this.flags.setInterrupt();
        // Restore the old EFLAGS contents from the STACK.
        this.popf();
        // Switch back to user mode.
        this.flags.enterUserMode();
    }

    /*
     * -------------------- Special operations -------------------- 
     */

    /**
     * This method invalidates the TLB
     * @throws {ExceptionError} If an exception was generated
     */
    private invtlb(): void {
        // Check whether CPU is in user mode.
        if (this.flags.isInUserMode()) {
            // CPU is not in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        this.mmu.invalidateTLB();
    }

    //////////////////////////////////////////////////////////////////

    public readRegister(registerNumer: RegisterNumbers, ignorePermissions: boolean = false): DoubleWord {

        if (!ignorePermissions && registerNumer === RegisterNumbers.EIR) {
            // Reading to the EIR register is not allowed.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        // Check if the decoded register is readable in user mode.
        if (!ignorePermissions && this.flags.isInUserMode() && (
            registerNumer === RegisterNumbers.EIP || 
            registerNumer === RegisterNumbers.PTP || 
            registerNumer === RegisterNumbers.NPTP || 
            registerNumer === RegisterNumbers.VMPTR)) {
            // Reading the EIP, PTP, NPTP or VMPTR register is only allowed in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        return this.registers[registerNumer] as DoubleWord;
    }

    public writeRegister(registerNumer: RegisterNumbers, value: DoubleWord, ignorePermissions: boolean = false): void {

        if (!ignorePermissions && registerNumer === RegisterNumbers.EIR) {
            // Writing to the EIR register is not allowed.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }

        // Check if the decoded register is writable in user mode.
        if (!ignorePermissions && this.flags.isInUserMode() && (
            registerNumer === RegisterNumbers.EIP || 
            registerNumer === RegisterNumbers.PTP || 
            registerNumer === RegisterNumbers.NPTP || 
            registerNumer === RegisterNumbers.VMPTR)) {
            // Writing to the EIP, PTP, NPTP or VMPTR register is only allowed in kernel mode.
            throw new ExceptionError(InterruptNumbers.GENERAL_PROTECTION_FAULT);
        }
        
        this.registers[registerNumer] = value;
    }


    public checkOperandType(instructionOperand: InstructionOperand, allowedTypes: DecodedOperandTypes = DecodedOperandTypes.ALL): void {
        if ((instructionOperand.type & allowedTypes) === 0) {
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
    }

    private readOperandValue(instructionOperand: InstructionOperand, allowedTypes: DecodedOperandTypes = DecodedOperandTypes.ALL): DoubleWord {
        if ((instructionOperand.type & allowedTypes) === 0) {
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }

        switch (instructionOperand.type) {
            case DecodedOperandTypes.IMMEDIATE:
                return instructionOperand.value;
            case DecodedOperandTypes.REGISTER_DIRECT:
                return this.readRegister(instructionOperand.value as RegisterNumbers) as DoubleWord;
            case DecodedOperandTypes.REGISTER_INDIRECT:
                {
                    const registerValue: DoubleWord = this.readRegister(instructionOperand.value as RegisterNumbers) as DoubleWord;
                    return this.mmu.readDoublewordFrom(registerValue as VirtualAddress, false);
                }
            case DecodedOperandTypes.MEMORY_ADDRESS:
                return this.mmu.readDoublewordFrom(instructionOperand.value as VirtualAddress, false);
            default:
                throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
    }

    private writeOperandValue(target: InstructionOperand, value: DoubleWord, allowedTypes: DecodedOperandTypes = ~DecodedOperandTypes.IMMEDIATE): void {
        if ((target.type & allowedTypes) === 0) {
            throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
        // Write the result to the location defined by the second operand.
        switch (target.type) {
            case DecodedOperandTypes.REGISTER_DIRECT:
                this.writeRegister(target.value as RegisterNumbers, value);
                break;
            case DecodedOperandTypes.REGISTER_INDIRECT: {
                const registerValue = this.readRegister(target.value as RegisterNumbers) as DoubleWord;
                this.mmu.writeDoublewordTo(registerValue as VirtualAddress, value, false);
                break;
            }
            case DecodedOperandTypes.MEMORY_ADDRESS:
                this.mmu.writeDoublewordTo(target.value as VirtualAddress, value, false);
                break;
            default:
                throw new ExceptionError(InterruptNumbers.INVALID_OPCODE);
        }
    }

    /**
     * Read a buffer bytewise from memory until the first zero byte and return it as ASCII string
     * @param address The start of the buffer.
     * @throws {ExceptionError} If an exception was generated
     * @returns ASCII string of the content
     * @author Laurin Gehlenborg
     */
    private loadZeroTerminatedASCIIStringFromMemory(address: DoubleWord): string {
        let str: string = "";
        let currentDoubleWord: DoubleWord;
        let addressValue = address;
        while(true) {
            currentDoubleWord = this.mmu.readDoublewordFrom(addressValue, false);
            addressValue = DoubleWord.fromNumber(addressValue + 4);

            for (let index = 0; index < 4; index++) {
                const byte = DoubleWord.getBitsStartingAt(currentDoubleWord, index * Byte.NUMBER_OF_BITS as DoubleWord.BitIndex, Byte.NUMBER_OF_BITS as DoubleWord.BitCount)
                if (byte === 0)
                {
                    return str
                }
                str += String.fromCharCode(byte);
            }
        }
    }

    /**
     * Pop a value from stack and return it for CPU-internal usage.
     * @throws {ExceptionError} If an exception was generated
     * @returns 32 bit value from stack.
     * @author Laurin Gehlenborg
     */
    private internal_pop(): DoubleWord {
        const oldEAX = this.registers[RegisterNumbers.EAX] as DoubleWord;
        this.pop(new InstructionOperand(DecodedOperandTypes.REGISTER_DIRECT, DoubleWord.ZERO)) // 0 for EAX
        const poppedValue = this.registers[RegisterNumbers.EAX] as DoubleWord;
        this.registers[RegisterNumbers.EAX] = oldEAX;
        return poppedValue;
    }

    /**
     * Trigger an External Interrupt
     */
    public triggertExternalInterrupt(number: InterruptNumbers): void {
        //Add interrupt to list to be executed after current instruction finishes
        this.interruptQueue.push(number);
    }

    /**
     * Reset the cpu
     */
    public reset(): void {
        // TODO implement
        this.logToLogger("KERNEL PANIC! RESETING SIMULATOR");
    }

    /**
     * Send a message to be appended to the log-widget in the main window.
     * @param message The message that gets appended to the log-widget.
     */
    public logToLogger(message: string): void {
        this._guiLogger.push(message);
        this._debugLogger.push(message);
    }


    /**
     * This function is used to help convert an error into a string for logging.
     * @param error Ther error that should be turned into a string.
     * @returns The error in string format.
     */
    private errorToString(error: unknown): string {
        if (error instanceof Error) {
            return error.message;
        }

        if (typeof error === "string") {
            return error;
        }

        if (typeof error === "number" || typeof error === "boolean") {
            return String(error);
        }

        try {
            return JSON.stringify(error);
        } catch {
            return "Unknown error type";
        }
    }

    /**
     * This function is used to add a breakpoint to the breakpoint set.
     * @param breakpoint New breakpoint to stop the simulator on.
     */
    public addBreakpoint(breakpoint: PhysicalAddress) {
        this._breakpoints.add(breakpoint);
    }

    /**
     * This function is used to query all currently set breakpoints.
     * @returns All currently set breakpoints.
     */
    public getBreakpoints(): Set<PhysicalAddress> {
        return this._breakpoints;
    }

    /**
     * This function is used to remove a spewcific breakpoint from the breakpoint set.
     * @param breakpoint The breakpoint to be removed from the breakpoint set.
     */
    public removeBreakpoint(breakpoint: PhysicalAddress) {
        this._breakpoints.delete(breakpoint);
    }
}