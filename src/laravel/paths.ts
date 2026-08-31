import * as path from 'node:path';
import { promises as fs } from 'node:fs';

export function isPathInside(root: string, candidate: string): boolean {
    const relative = path.relative(path.resolve(root), path.resolve(candidate));
    return (
        relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
    );
}

export function resolveBladeResultPath(root: string, filePath: string): string | undefined {
    if (!filePath.trim()) {
        return undefined;
    }
    const candidate = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(root, filePath);
    if (!isPathInside(root, candidate) || !candidate.toLowerCase().endsWith('.blade.php')) {
        return undefined;
    }
    return candidate;
}

export async function resolveExistingBladeResultPath(
    root: string,
    filePath: string,
    canonicalRoot?: string,
): Promise<string | undefined> {
    const candidate = resolveBladeResultPath(root, filePath);
    if (!candidate) {
        return undefined;
    }
    try {
        const [resolvedRoot, canonicalCandidate] = await Promise.all([
            canonicalRoot ?? fs.realpath(root),
            fs.realpath(candidate),
        ]);
        return isPathInside(resolvedRoot, canonicalCandidate) ? candidate : undefined;
    } catch {
        return undefined;
    }
}

export function areSamePaths(left: string, right: string): boolean {
    const normalizedLeft = path.normalize(path.resolve(left));
    const normalizedRight = path.normalize(path.resolve(right));
    return process.platform === 'win32'
        ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
        : normalizedLeft === normalizedRight;
}
