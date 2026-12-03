// server/employee-id.js
// Normalizacion de cedulas y planificacion de regularizacion de _id en `employees`.

export const EMPLOYEE_REF_COLLECTIONS = [
    'ausencias',
    'comisiones',
    'descuentos',
    'salaries',
    'salaryCarryovers',
    'salaryHistory',
    'vales',
];

export function normalizeCedula(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/\D+/g, '').replace(/^0+/, '');
}

export function extractEmployeeCedula(doc) {
    if (!doc || typeof doc !== 'object') return '';
    return normalizeCedula(doc.dni ?? doc.ci ?? doc.documento ?? doc.cedula);
}

function isActive(emp) {
    return emp?.status !== 'INACTIVO' && !emp?.deleted;
}

export function planEmployeeIdRegularization(employees = []) {
    const migrations = [];
    const alreadyNormalized = [];
    const skippedNoCedula = [];
    const skippedDuplicates = [];
    const conflicts = [];

    const byCedula = new Map();

    for (const emp of employees) {
        if (!emp || emp._id === undefined || emp._id === null) continue;
        const id = String(emp._id);
        const cedula = extractEmployeeCedula(emp);

        if (!cedula) {
            skippedNoCedula.push({
                id,
                fullName: String(emp.fullName || '').trim(),
                rawDni: emp.dni ?? emp.ci ?? emp.documento ?? '',
                status: emp.status || '',
            });
            continue;
        }

        if (!byCedula.has(cedula)) byCedula.set(cedula, []);
        byCedula.get(cedula).push(emp);
    }

    for (const [cedula, group] of byCedula.entries()) {
        if (group.length === 1) {
            const emp = group[0];
            const id = String(emp._id);
            if (id === cedula) {
                alreadyNormalized.push({ id, fullName: String(emp.fullName || '').trim() });
            } else {
                migrations.push({
                    oldId: id,
                    newId: cedula,
                    fullName: String(emp.fullName || ''),
                    status: emp.status || '',
                });
            }
            continue;
        }

        // Si uno ya tiene _id === cedula, se conserva como titular y los demas se omiten.
        const alreadyOwner = group.find((emp) => String(emp._id) === cedula);
        if (alreadyOwner) {
            alreadyNormalized.push({
                id: String(alreadyOwner._id),
                fullName: String(alreadyOwner.fullName || '').trim(),
            });
            for (const other of group) {
                if (other === alreadyOwner) continue;
                skippedDuplicates.push({
                    id: String(other._id),
                    cedula,
                    fullName: String(other.fullName || '').trim(),
                    status: other.status || '',
                    reason: 'Cedula ya ocupada por registro normalizado',
                });
            }
            continue;
        }

        // Si hay mas de un ACTIVO con la misma cedula, se reporta conflicto sin migrar.
        const actives = group.filter(isActive);
        if (actives.length > 1) {
            conflicts.push({
                cedula,
                ids: group.map((emp) => String(emp._id)),
                names: group.map((emp) => String(emp.fullName || '').trim()),
                reason: 'Multiples funcionarios ACTIVOS con la misma cedula',
            });
            continue;
        }

        // Prioridad: el unico ACTIVO toma la cedula; los INACTIVOS conservan su _id actual.
        const winner = actives[0] || group[0];
        const reason =
            actives.length === 1 ? 'Cedula asignada al registro ACTIVO' : 'Cedula asignada al primer registro';

        migrations.push({
            oldId: String(winner._id),
            newId: cedula,
            fullName: String(winner.fullName || ''),
            status: winner.status || '',
        });

        for (const other of group) {
            if (other === winner) continue;
            skippedDuplicates.push({
                id: String(other._id),
                cedula,
                fullName: String(other.fullName || '').trim(),
                status: other.status || '',
                reason,
            });
        }
    }

    return {
        migrations,
        alreadyNormalized,
        skippedNoCedula,
        skippedDuplicates,
        conflicts,
    };
}
