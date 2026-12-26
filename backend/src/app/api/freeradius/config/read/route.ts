import { logError } from '@/server/logger';
import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import fs from 'fs/promises';
import path from 'path';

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

export async function POST(req: Request) {
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;
    try {
        const { filename } = await req.json();

        if (!filename || typeof filename !== 'string') {
            return NextResponse.json(
                { success: false, error: 'Filename is required' },
                { status: 400 }
            );
        }

        // Security Check: Strict path canonicalization & allowlist validation
        const fullPath = resolveSafeConfigPath(filename);
        if (!fullPath) {
            return NextResponse.json(
                { success: false, error: 'Access denied: Directory or path not allowed' },
                { status: 403 }
            );
        }

        try {
            if (process.platform !== 'win32') {
                const realBase = await fs.realpath(BASE_DIR);
                const realFile = await fs.realpath(fullPath);
                if (!realFile.startsWith(realBase + path.sep)) {
                    return NextResponse.json(
                        { success: false, error: 'Access denied: Target path escapes FreeRADIUS directory' },
                        { status: 403 }
                    );
                }
            }

            const content = await fs.readFile(fullPath, 'utf8');

            return NextResponse.json(
                { success: true, content },
                { headers: { 'Cache-Control': 'private, no-store' } }
            );
        } catch (_err: unknown) {
            // Fallback for Windows Dev Environment
            if (process.platform === 'win32') {
                let mockContent = `# Mock content for ${filename}\n# Path: ${fullPath}\n\n`;

                if (filename.includes('sites-')) {
                    mockContent += `server ${path.basename(filename)} {\n\tlisten {\n\t\ttype = auth\n\t\tipaddr = *\n\t\tport = 1812\n\t}\n\n\tauthorize {\n\t\tsql\n\t\teap\n\t}\n}`;
                } else if (filename.includes('mods-')) {
                    mockContent += `${path.basename(filename)} {\n\tdriver = "rlm_${path.basename(filename)}"\n\t# Module configuration...\n}`;
                } else if (filename === 'radiusd.conf') {
                    mockContent += `prefix = /usr\nexec_prefix = /usr\nsysconfdir = /etc\n\nlog {\n\tdestination = files\n\tfile = \${logdir}/radius.log\n}`;
                }

                return NextResponse.json(
                    { success: true, content: mockContent },
                    { headers: { 'Cache-Control': 'private, no-store' } }
                );
            }

            return NextResponse.json(
                { success: false, error: 'File not found or unreadable' },
                { status: 404 }
            );
        }
    } catch (error: unknown) {
        logError('Error reading config file:', error);
        return NextResponse.json(
            { success: false, error: 'Failed to read file' },
            { status: 500 }
        );
    }
}
