export class LatestRunQueue {
    private readonly versions = new Map<string, number>();
    private readonly tails = new Map<string, Promise<void>>();
    private nextVersion = 0;

    invalidate(key: string): number {
        const version = ++this.nextVersion;
        this.versions.set(key, version);
        return version;
    }

    isCurrent(key: string, version: number): boolean {
        return this.versions.get(key) === version;
    }

    invalidateAll(): void {
        this.versions.clear();
    }

    enqueue<T>(group: string, key: string, version: number, task: () => Promise<T>): Promise<T | undefined> {
        const previous = this.tails.get(group) ?? Promise.resolve();
        const execution = previous
            .catch(() => undefined)
            .then(() => {
                if (!this.isCurrent(key, version)) {
                    return undefined;
                }
                return task();
            });
        const tail = execution.then(
            () => undefined,
            () => undefined,
        );
        this.tails.set(group, tail);
        void tail.then(() => {
            if (this.tails.get(group) === tail) {
                this.tails.delete(group);
            }
            if (this.versions.get(key) === version) {
                this.versions.delete(key);
            }
        });
        return execution;
    }
}
