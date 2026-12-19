import { getMainWindow } from "..";
import { DoubleWord } from "../../types/binary/DoubleWord";
import { DecodedOperandTypes } from "../../types/enumerations/DecodedOperandTypes";
import { EncodedOperandTypes } from "../../types/enumerations/EncodedOperandTypes";
import { OpCode } from "../../types/enumerations/OpCode";
import { MAX_LOG_LINES } from "../../types/enumerations/ProgramExecutionStepping";
import { RegisterNumbers } from "../../types/enumerations/RegisterNumbers";

/**
 * Stores the most recent log messages in a fixed-size circular buffer.
 */
export class GUILogger {

    private readonly _buffer: (BinaryIntructionLog | string)[];

    /**
     * Index where the next message will be written.
     */
    private _writeIndex = 0;

    /**
     * Number of messages currently stored.
     */
    private _size = 0;

    public constructor() {
        this._buffer = new Array<string>(MAX_LOG_LINES);
    }

    /**
     * Adds a message to the circular buffer.
     * Overwrites the oldest message when the buffer is full.
     */
    public push(message: BinaryIntructionLog | string): void {
        this._buffer[this._writeIndex] = message;

        this._writeIndex = (this._writeIndex + 1) % MAX_LOG_LINES;

        if (this._size < MAX_LOG_LINES) {
            this._size++;
        }
    }

    /**
     * Sends all currently stored messages to the GUI,
     * ordered from oldest to newest.
     */
    public flush(): void {
        if (this._size === 0) {
            return;
        }

        let batch: (BinaryIntructionLog | string)[];

        if (this._size < MAX_LOG_LINES) {
            batch = this._buffer.slice(0, this._size);
        } else {
            batch = [
                ...this._buffer.slice(this._writeIndex),
                ...this._buffer.slice(0, this._writeIndex)
            ];
        }

        this.sendBatchToLog(batch);

        this._writeIndex = 0
        this._size = 0;
    }

    /**
     * Sends a batch of logs to the GUI log widget.
     */
    private sendBatchToLog(logBatch: (BinaryIntructionLog | string)[]): void {

        if (getMainWindow() === undefined) {
            return;
        }

        for (let index = 0; index < logBatch.length; index++) {
            if (typeof logBatch[index] === "string") {
                continue;
            }

            logBatch[index] = GUILogger.getLogText(logBatch[index] as BinaryIntructionLog);
        }

        getMainWindow()!.webContents.send("update_log", logBatch as string[]);
    }

    /**
     * Releases the buffer.
     */
    public dispose(): void {
        this.flush();

        this._size = 0;
        this._writeIndex = 0;
        this._buffer.length = 0;
    }

    public static getLogText(instruction: BinaryIntructionLog): string {
        const currentOperation = "Executing:    " + OpCode[instruction[0]]; 

        if (instruction[1] === null && instruction[2] === null) {
            return currentOperation;
        }

        const operand1 = instruction[1]!;

        if (instruction[2] === null) {
            if (operand1[0] === EncodedOperandTypes.IMMEDIATE) {
                return currentOperation + " 0x" + operand1[1].toString(16);
            }  
            if (operand1[0] === EncodedOperandTypes.REGISTER_DIRECT) {
                return currentOperation + " %" + RegisterNumbers[(operand1[1] as [DoubleWord, DoubleWord])[0]] + " (0x" + (operand1[1] as [DoubleWord, DoubleWord])[1].toString(16) + ")";
            }
            if (operand1[0] === EncodedOperandTypes.REGISTER_INDIRECT) {
                return currentOperation + " *%" + RegisterNumbers[(operand1[1] as [DoubleWord, DoubleWord, DoubleWord])[0]] + " (*0x" + (operand1[1] as [DoubleWord, DoubleWord, DoubleWord])[1].toString(16) + ")" + " (0x" + (operand1[1] as [DoubleWord, DoubleWord, DoubleWord])[2].toString(16) + ")";
            }
            if (operand1[0] === EncodedOperandTypes.MEMORY_ADDRESS) {
                return currentOperation + " @0x" + (operand1[1] as [DoubleWord, DoubleWord])[0].toString(16) + " ($0x" + (operand1[1] as [DoubleWord, DoubleWord])[1].toString(16) + ")";
            }
        } else {
            const operand2 = instruction[2]!;

            let text = currentOperation + " 0x" + operand1[1].toString(16);

            if (operand2[0] === EncodedOperandTypes.IMMEDIATE) {
                text += ", 0x" + operand2[1].toString(16);
            } else if (operand2[0] === EncodedOperandTypes.REGISTER_DIRECT) {
                text += ", %" + RegisterNumbers[(operand2[1] as [DoubleWord, DoubleWord])[0]] + " (0x" + (operand2[1] as [DoubleWord, DoubleWord])[1].toString(16) + ")";
            } else if (operand2[0] === EncodedOperandTypes.REGISTER_INDIRECT) {
                text += ", *%" + RegisterNumbers[(operand2[1] as [DoubleWord, DoubleWord, DoubleWord])[0]] + " (*0x" + (operand2[1] as [DoubleWord, DoubleWord, DoubleWord])[1].toString(16) + ")" + " (0x" + (operand2[1] as [DoubleWord, DoubleWord, DoubleWord])[2].toString(16) + ")";
            } else if (operand2[0] === EncodedOperandTypes.MEMORY_ADDRESS) {
                text += ", @0x" + (operand2[1] as [DoubleWord, DoubleWord])[0].toString(16) + ")" + " (0x" + (operand2[1] as [DoubleWord, DoubleWord])[1].toString(16) + ")";
            }

            return text;
        }

        return "Instruction could not be Decoded";
    }
}

export type BinaryIntructionLog = [OpCode, [DecodedOperandTypes, DoubleWord | [DoubleWord, DoubleWord] | [DoubleWord, DoubleWord, DoubleWord]] | null, [DecodedOperandTypes, DoubleWord | [DoubleWord, DoubleWord]| [DoubleWord, DoubleWord, DoubleWord]] | null];
