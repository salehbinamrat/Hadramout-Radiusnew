import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError, logWarn } from '@/server/logger';
import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import fs from 'fs/promises';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';

const execFileAsync = promisify(execFile);

// Base FreeRADIUS configuration directory
const BASE_DIR = '/etc/freeradius/3.0';

// Allowed directories (whitelist for security)
const ALLOWED_DIRS = [
    '.', // base dir
    'sites-enabled',
    'sites-available',
    'mods-enabled',
    'mods-available',
    'policy.d',
    'dictionary.d',
];

function resolveSafeConfigPath(filename: string): string | null {
    if (!filename || filename.includes('\0') || path.isAbsolute(filename)) {
        return null;
    }
    const normalizedPath = path.normalize(filename);
    if (
        normalizedPath === '.' ||
        normalizedPath === '..' ||
        normalizedPath.startsWith('..' + path.sep) ||
        normalizedPath.split(/[\\/]/).includes('..')
    ) {
        return null;
    }

    const dirName = path.dirname(normalizedPath).replace(/\\/g, '/');
    const isAllowed = ALLOWED_DIRS.some((allowed) =>
        allowed === '.' ? dirName === '.' : dirName === allowed || dirName.startsWith(allowed + '/')
    );
    if (!isAllowed) return null;

    const resolvedBase = path.resolve(BASE_DIR);
    const resolvedTarget = path.resolve(resolvedBase, normalizedPath);
    if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
        return null;
    }
    return resolvedTarget;
}

async function verifyRealContainment(targetPath: string): Promise<boolean> {
    try {
        const realBase = await fs.realpath(BASE_DIR);
        const targetDir = path.dirname(targetPath);
        const realTargetDir = await fs.realpath(targetDir);
        if (realTargetDir !== realBase && !realTargetDir.startsWith(realBase + path.sep)) {
            return false;
        }
        try {
            const realFile = await fs.realpath(targetPath);
            if (!realFile.startsWith(realBase + path.sep)) {
                return false;
            }
        } catch {
            // File may not exist yet; directory containment already verified.
        }
        return true;
    } catch {
        return false;
    }
}

export async function POST(req: Request) {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;
    try {
        const { filename, content } = await req.json();

        if (!filename || typeof filename !== 'string') {
            return NextResponse.json(
                { success: false, error: 'Filename is required' },
                { status: 400 }
            );
        }

        if (typeof content !== 'string') {
            return NextResponse.json(
                { success: false, error: 'Content must be a string' },
                { status: 400 }
            );
        }

        // Security Check: Strict path canonicalization & allowlist validation
        const filePath = resolveSafeConfigPath(filename);
        if (!filePath) {
            return NextResponse.json(
                { success: false, error: 'Access denied: Directory or path not allowed' },
                { status: 403 }
            );
        }

        // Skip backup/save logic on Windows Dev
        if (process.platform === 'win32') {
            logInfo(`[Mock Save] Would save to ${filePath}`);
            logInfo(`[Mock Content Length] ${content.length} chars`);
            return NextResponse.json({
                success: true,
                message: 'File saved successfully (Mock)',
            });
        }

        if (!(await verifyRealContainment(filePath))) {
            return NextResponse.json(
                { success: false, error: 'Access denied: Target path escapes FreeRADIUS directory' },
                { status: 403 }
            );
        }

        // Keep rollback backup strictly OUTSIDE /etc/freeradius/3.0 so FreeRADIUS
        // ($INCLUDE mods-enabled/ & sites-enabled/) never loads stale .bak files.
        const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fr-cfg-bak-'));
        const backupPath = path.join(backupDir, path.basename(filePath));
        let hadBackup = false;

        try {
            try {
                await fs.copyFile(filePath, backupPath);
                hadBackup = true;
            } catch (err) {
                logWarn(`Failed to create rollback backup: ${err}`);
            }

            // Write new content
            await fs.writeFile(filePath, content, 'utf8');

            try {
                await execFileAsync('freeradius', ['-C'], { timeout: 15000 });
            } catch (err: unknown) {
                // If syntax check fails, restore original file immediately
                if (hadBackup) {
                    await fs.copyFile(backupPath, filePath);
                }
                const errObj = err as { stderr?: string; message?: string };
                return NextResponse.json(
                    {
                        success: false,
                        error: `Config syntax check failed! Changes reverted. Error: ${errObj?.stderr || errObj?.message || 'Unknown error'}`,
                    },
                    { status: 400 }
                );
            }

            return NextResponse.json({
                success: true,
                message: 'File saved successfully',
            });
        } finally {
            await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        }
    } catch (error: unknown) {
        logError('Error saving config file:', error);
        return NextResponse.json(
            { success: false, error: getErrorMessage(error) || 'Failed to save file' },
            { status: 500 }
        );
    }
}
