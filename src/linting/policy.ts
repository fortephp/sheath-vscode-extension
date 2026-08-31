import * as path from 'node:path';

export function shouldRestartEditorForSavedFile(filePath: string): boolean {
    const lowerPath = filePath.toLowerCase();
    if (lowerPath.endsWith('.blade.php')) {
        return false;
    }

    const name = path.basename(lowerPath);
    return lowerPath.endsWith('.php') || name === 'composer.json' || name === 'composer.lock';
}

export function buildProjectScanArgs(cachePath: string, processes: number): string[] {
    const args = ['sheath:lint', '--format=json', '--cache', `--cache-location=${cachePath}`];
    if (processes > 1) {
        args.push('--parallel-if-available', `--processes=${processes}`);
    }
    return args;
}
