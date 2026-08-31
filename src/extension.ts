import type * as vscode from 'vscode';
import { SheathController } from './application/controller';

let controller: SheathController | undefined;

export function activate(context: vscode.ExtensionContext): void {
    controller = new SheathController(context);
    context.subscriptions.push(controller);
    controller.start();
}

export function deactivate(): void {
    controller?.dispose();
    controller = undefined;
}
