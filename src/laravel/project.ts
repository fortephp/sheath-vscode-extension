import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isPathInside } from './paths';

export interface LaravelProject {
    root: string;
    artisan: string;
    folder: vscode.WorkspaceFolder;
}

export function findLaravelProject(uri: vscode.Uri): LaravelProject | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || uri.scheme !== 'file') {
        return undefined;
    }

    const boundary = path.resolve(folder.uri.fsPath);
    let current = path.dirname(uri.fsPath);
    while (isPathInside(boundary, current)) {
        const project = projectInDirectory(current, folder);
        if (project) {
            return project;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    return undefined;
}

export function projectAtWorkspaceRoot(folder: vscode.WorkspaceFolder): LaravelProject | undefined {
    return projectInDirectory(folder.uri.fsPath, folder);
}

export function isBladeDocument(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && document.fileName.toLowerCase().endsWith('.blade.php');
}

function projectInDirectory(root: string, folder: vscode.WorkspaceFolder): LaravelProject | undefined {
    const artisan = path.join(root, 'artisan');
    try {
        return fs.statSync(artisan).isFile() ? { root, artisan, folder } : undefined;
    } catch {
        return undefined;
    }
}
