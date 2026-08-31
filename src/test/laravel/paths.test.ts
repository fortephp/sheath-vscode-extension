import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
    areSamePaths,
    isPathInside,
    resolveBladeResultPath,
    resolveExistingBladeResultPath,
} from '../../laravel/paths';

test('uses path segments instead of unsafe string prefixes', () => {
    const root = path.resolve('workspace', 'site');
    assert.equal(isPathInside(root, path.join(root, 'resources', 'views')), true);
    assert.equal(isPathInside(root, `${root}-other`), false);
});

test('compares paths using the host filesystem case rules', () => {
    const left = path.join('project', 'View.blade.php');
    const right = path.join('project', 'view.blade.php');
    assert.equal(areSamePaths(path.join('project', 'views', '..', 'View.blade.php'), left), true);
    assert.equal(areSamePaths(left, right), process.platform === 'win32');
});

test('accepts only Blade results inside the Laravel root', () => {
    const root = path.resolve('workspace', 'site');
    assert.equal(
        resolveBladeResultPath(root, 'resources/views/home.blade.php'),
        path.join(root, 'resources', 'views', 'home.blade.php'),
    );
    assert.equal(resolveBladeResultPath(root, '../outside.blade.php'), undefined);
    assert.equal(resolveBladeResultPath(root, 'resources/views/home.php'), undefined);
});

test('canonicalizes existing result files before accepting them', async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'sheath-paths-'));
    const relative = 'resources/views/home.blade.php';
    mkdirSync(path.join(root, 'resources', 'views'), { recursive: true });
    writeFileSync(path.join(root, relative), '');
    t.after(() => rmSync(root, { recursive: true, force: true }));

    assert.equal(await resolveExistingBladeResultPath(root, relative), path.join(root, relative));
    assert.equal(await resolveExistingBladeResultPath(root, 'missing.blade.php'), undefined);
});

test('rejects Blade files reached through a symlink outside the Laravel root', async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'sheath-root-'));
    const outside = mkdtempSync(path.join(tmpdir(), 'sheath-outside-'));
    const outsideViews = path.join(outside, 'views');
    const linkedViews = path.join(root, 'resources', 'views');
    mkdirSync(path.join(root, 'resources'), { recursive: true });
    mkdirSync(outsideViews, { recursive: true });
    writeFileSync(path.join(outsideViews, 'escaped.blade.php'), '');
    symlinkSync(outsideViews, linkedViews, process.platform === 'win32' ? 'junction' : 'dir');
    t.after(() => {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
    });

    assert.equal(await resolveExistingBladeResultPath(root, 'resources/views/escaped.blade.php'), undefined);
});
