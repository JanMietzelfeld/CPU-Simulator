import { createWriteStream, mkdirSync, WriteStream } from "node:fs";
import { dirname } from "node:path";
import { BinaryIntructionLog, GUILogger } from "./GUILogger";

export class DebugLogger {

    public static readonly logging: boolean = false;

    /**
     * This field acts as log buffer.
     */
    private _buffer: ([...BinaryIntructionLog, number] | string)[] = [];

    /**
     * This field  stores the current timer to flush the buffer once it times ou.
     */
    private _timer: NodeJS.Timeout | null = null;

    /**
     * This field stores the maximum size the buffer can grow to until it gets flushed automatically.
     */
    private readonly _maxBatchSize: number;

    /**
     * This field stores the time in milliseconds it takes until the _timer runs out.
     */
    private readonly _flushIntervalMs: number;

    private indention: number = 0;

    private stream: WriteStream | undefined;

    private readonly filename: string = `./logs/debug-${new Date().toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-")}_pid-${process.pid}.log`;


    /**
     * This constructor creates an abstract batch logger.
     * @param maxBatchSize The maximum batch size of logs that get collected before a flush is triggered.
     * @param flushInterval The interval in ms in which the log buffer gets flushed.
     * @param debounceMode Turns debounce mode on or off. In debounce mode the timer gets reset each time a message comes in.
     */
    public constructor(maxBatchSize: number = 50, flushInterval: number = 100) {
        this._maxBatchSize = maxBatchSize;
        this._flushIntervalMs = flushInterval;

        // Sets permanent interval timer if debounce mode is disabled.
        this._timer = setInterval(() => this.flush(), this._flushIntervalMs);
    }

    /**
     * This function adds a new message to the internal buffer and flushes it once the maxBatchSize is exceeded.
     * It also resets the timer if debounce mode is enabled.
     * @param message The message to put into the log buffer.
     */
    public push(message: BinaryIntructionLog | string) {
        if (!DebugLogger.logging) {
            return
        }

        let input: ([...BinaryIntructionLog, number] | string);

        if (typeof message === "string") {
            input = "  ".repeat(this.indention) + message;
        } else {
            input = [...message, this.indention]
        }

        this._buffer.push(input);

        if (this._buffer.length >= this._maxBatchSize) {
            this.flush();
        }
    }


    public addIndentation() {
        this.indention++;
    }

    public removeIndentation() {
        this.indention = this.indention === 0 ? 0 : this.indention -1;
    }

    /**
     * This method flushes the internal batch buffer to the log destination.
     * @returns 
     */
    public flush() {
        if (this._buffer.length === 0) {
            return;
        }

        const batchToSend = [...this._buffer];
        this._buffer = [];
        this.sendBatchToLog(batchToSend);
    }

    /**
    * This Method sends a batch of logs to the GUI log widget.
    * @param logBatch The batch of logs that should be sent to the GUI log widget.
    */
    private sendBatchToLog(logBatch: ([...BinaryIntructionLog, number] | string)[]): void {
        if (DebugLogger.logging && logBatch.length !== 0) {
            if (!this.stream) {
                mkdirSync(dirname(this.filename), { recursive: true });

                this.stream = createWriteStream(this.filename, {
                    flags: "w"
                });
            }

            for (let index = 0; index < logBatch.length; index++) {
                if (typeof logBatch[index] === "string") {
                    continue;
                }

                logBatch[index] = "  ".repeat(logBatch[index][3] as number) 
                        + GUILogger.getLogText(logBatch[index].slice(0, 3) as BinaryIntructionLog);
            }

            this.stream.write(logBatch.join("\n") + "\n");
        }
    }

    /**
     * Disposes the logger and closes the file stream.
     */
    public async dispose(): Promise<void> {
        if (this._timer !== null) {
            clearInterval(this._timer);
            this._timer = null;
        }

        this.flush();

        if (!this.stream) {
            return;
        }

        const stream = this.stream;
        this.stream = undefined;

        await new Promise<void>((resolve, reject) => {
            stream.end((error?: Error | null) => {
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            });
        });
    }
}


