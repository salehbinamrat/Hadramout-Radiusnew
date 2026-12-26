import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export async function POST() {
    const authCheck = await requireGlobalOperation(requirePermission('settings.edit'));
    if (!authCheck.authorized) return authCheck.response;
    try {
        // Stop FreeRADIUS service
        try {
            await execFileAsync('systemctl', ['stop', 'freeradius'], { timeout: 10000 });
        } catch {
            await execFileAsync('service', ['freeradius', 'stop'], { timeout: 10000 });
        }

        // Wait a moment for service to stop
        await new Promise(resolve => setTimeout(resolve, 1000));

        let statusOutput = 'inactive';
        try {
            const res = await execFileAsync('systemctl', ['is-active', 'freeradius'], { timeout: 5000 });
            statusOutput = res.stdout;
        } catch {
            statusOutput = 'inactive';
        }
        const running = statusOutput.trim() === 'active';

        if (running) {
            throw new Error('Service failed to stop');
        }

        return NextResponse.json({
            success: true,
            message: 'FreeRADIUS stopped successfully'
        });

    } catch (error: unknown) {
        logError('Error stopping FreeRADIUS:', error);
        return NextResponse.json(
            { success: false, error: getErrorMessage(error) || 'Failed to stop FreeRADIUS' },
            { status: 500 }
        );
    }
}
