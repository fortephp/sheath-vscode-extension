interface DebounceScheduler {
    setTimeout(callback: () => void, delayMilliseconds: number): NodeJS.Timeout;
    clearTimeout(timer: NodeJS.Timeout): void;
}

const systemScheduler: DebounceScheduler = {
    setTimeout: (callback, delayMilliseconds) => setTimeout(callback, delayMilliseconds),
    clearTimeout: (timer) => clearTimeout(timer),
};

export class KeyedDebouncer {
    private readonly timers = new Map<string, NodeJS.Timeout>();

    constructor(
        private readonly delayMilliseconds: number,
        private readonly action: (key: string) => void,
        private readonly scheduler: DebounceScheduler = systemScheduler,
    ) {}

    schedule(key: string): void {
        const previous = this.timers.get(key);
        if (previous) {
            this.scheduler.clearTimeout(previous);
        }
        this.timers.set(
            key,
            this.scheduler.setTimeout(() => {
                this.timers.delete(key);
                this.action(key);
            }, this.delayMilliseconds),
        );
    }

    dispose(): void {
        for (const timer of this.timers.values()) {
            this.scheduler.clearTimeout(timer);
        }
        this.timers.clear();
    }
}
