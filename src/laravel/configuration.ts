import * as vscode from 'vscode';
import type { LaravelConfiguration } from './phpRuntime';

export interface SheathConfiguration {
    enabled: boolean;
    phpCommand: string;
    runOnStartup: boolean;
    lintOnChange: boolean;
    lintOnSave: boolean;
    debounceMilliseconds: number;
    timeoutMilliseconds: number;
    projectScanProcesses: number;
}

export interface ProjectConfiguration {
    sheath: SheathConfiguration;
    laravel: LaravelConfiguration;
}

export function getProjectConfiguration(folder: vscode.WorkspaceFolder): ProjectConfiguration {
    const sheath = vscode.workspace.getConfiguration('sheath', folder.uri);
    return {
        sheath: {
            enabled: sheath.get('enabled', true),
            phpCommand: sheath.get('phpCommand', ''),
            runOnStartup: sheath.get('runOnStartup', true),
            lintOnChange: sheath.get('lintOnChange', true),
            lintOnSave: sheath.get('lintOnSave', true),
            debounceMilliseconds: sheath.get('debounceMilliseconds', 400),
            timeoutMilliseconds: sheath.get('timeoutMilliseconds', 60_000),
            projectScanProcesses: sheath.get('projectScanProcesses', 8),
        },
        laravel: vscode.workspace.getConfiguration('Laravel', folder.uri),
    };
}

export function isRelevantConfigurationChange(
    event: vscode.ConfigurationChangeEvent,
    scope?: vscode.ConfigurationScope,
): boolean {
    return (
        event.affectsConfiguration('sheath', scope) ||
        event.affectsConfiguration('Laravel.phpCommand', scope) ||
        event.affectsConfiguration('Laravel.phpEnvironment', scope)
    );
}
