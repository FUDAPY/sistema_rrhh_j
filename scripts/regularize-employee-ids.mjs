// scripts/regularize-employee-ids.mjs
// Regulariza los _id de `employees` para que coincidan con el numero de cedula normalizado
// y actualiza todas las referencias (`employeeId` y `funcionarioId`) en colecciones relacionadas.
//
// Uso:
//   npm run employees:regularize-ids             (dry-run: solo muestra el plan)
//   npm run employees:regularize-ids -- --apply  (crea respaldo JSON y ejecuta la migracion)
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { connectDb, closeDb } from '../server/db.js';
import { EMPLOYEE_REF_COLLECTIONS, planEmployeeIdRegularization } from '../server/employee-id.js';

const apply = process.argv.includes('--apply');

async function createBackup(db) {
    const backupDir = path.resolve(process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `regularize-employee-ids-${stamp}.json`);

    const snapshot = {
        createdAt: new Date().toISOString(),
        collections: {},
    };

    for (const colName of ['employees', ...EMPLOYEE_REF_COLLECTIONS]) {
        snapshot.collections[colName] = await db.collection(colName).find({}).toArray();
    }

    fs.writeFileSync(backupPath, JSON.stringify(snapshot, null, 2), 'utf8');
    return backupPath;
}

async function main() {
    const db = await connectDb();
    try {
        const employeesCol = db.collection('employees');
        const employees = await employeesCol.find({}).toArray();
        const plan = planEmployeeIdRegularization(employees);

        console.log(`Modo: ${apply ? 'APPLY (ESCRITURA REAL)' : 'DRY-RUN (solo lectura)'}`);
        console.log(`Total funcionarios:     ${employees.length}`);
        console.log(`A migrar:               ${plan.migrations.length}`);
        console.log(`Ya normalizados:        ${plan.alreadyNormalized.length}`);
        console.log(`Omitidos (sin cedula):  ${plan.skippedNoCedula.length}`);
        console.log(`Omitidos (duplicados):  ${plan.skippedDuplicates.length}`);
        console.log(`Conflictos criticos:    ${plan.conflicts.length}`);

        if (plan.skippedNoCedula.length) {
            console.log('\nOmitidos sin cedula valida:');
            for (const item of plan.skippedNoCedula) {
                console.log(`  - ${item.id} | ${item.status} | ${item.fullName} (dni="${item.rawDni}")`);
            }
        }

        if (plan.skippedDuplicates.length) {
            console.log('\nOmitidos por cedula duplicada (conservan su _id actual):');
            for (const item of plan.skippedDuplicates) {
                console.log(`  - ${item.id} | ${item.status} | ${item.fullName} (CI ${item.cedula}) -> ${item.reason}`);
            }
        }

        if (plan.conflicts.length) {
            console.error('\nERROR: Existen conflictos criticos (multiples ACTIVOS con misma cedula):');
            for (const conflict of plan.conflicts) {
                console.error(`  - CI ${conflict.cedula}: ${conflict.ids.join(', ')} (${conflict.names.join(' / ')})`);
            }
            process.exitCode = 1;
            return;
        }

        if (!apply) {
            console.log('\nDry-run completado sin cambios. Ejecuta con --apply para regularizar la base.');
            return;
        }

        if (plan.migrations.length === 0) {
            console.log('\nNo hay funcionarios pendientes de regularizacion.');
            return;
        }

        const backupPath = await createBackup(db);
        console.log(`\nRespaldo creado en: ${backupPath}`);

        const refStats = Object.fromEntries(
            EMPLOYEE_REF_COLLECTIONS.map((col) => [col, { employeeId: 0, funcionarioId: 0 }])
        );
        const migratedOldIds = [];

        for (const item of plan.migrations) {
            const original = await employeesCol.findOne({ _id: item.oldId });
            if (!original) {
                throw new Error(`No se encontro el documento original employees._id=${item.oldId}`);
            }

            const migratedDoc = {
                ...original,
                _id: item.newId,
                legacyId: item.oldId,
                updatedAt: new Date(),
            };

            await employeesCol.insertOne(migratedDoc);

            for (const colName of EMPLOYEE_REF_COLLECTIONS) {
                const col = db.collection(colName);
                const resEmp = await col.updateMany({ employeeId: item.oldId }, { $set: { employeeId: item.newId } });
                const resFunc = await col.updateMany(
                    { funcionarioId: item.oldId },
                    { $set: { funcionarioId: item.newId } }
                );
                refStats[colName].employeeId += resEmp.modifiedCount;
                refStats[colName].funcionarioId += resFunc.modifiedCount;
            }

            await employeesCol.deleteOne({ _id: item.oldId });
            migratedOldIds.push(item.oldId);
        }

        // Verificacion de integridad post-migracion
        const finalCount = await employeesCol.countDocuments({});
        let orphanCount = 0;
        for (const colName of EMPLOYEE_REF_COLLECTIONS) {
            const col = db.collection(colName);
            const orphans = await col.countDocuments({
                $or: [{ employeeId: { $in: migratedOldIds } }, { funcionarioId: { $in: migratedOldIds } }],
            });
            orphanCount += orphans;
        }

        console.log('\nReferencias actualizadas por coleccion:');
        for (const [colName, counts] of Object.entries(refStats)) {
            console.log(
                `  - ${colName.padEnd(18)} employeeId=${counts.employeeId}, funcionarioId=${counts.funcionarioId}`
            );
        }
        console.log(`\nVerificacion final:`);
        console.log(`  - Funcionarios antes/despues: ${employees.length} -> ${finalCount}`);
        console.log(`  - Referencias huerfanas:      ${orphanCount}`);

        if (finalCount !== employees.length || orphanCount > 0) {
            throw new Error('Fallo la verificacion de integridad post-migracion');
        }

        console.log('\nRegularizacion completada exitosamente.');
    } finally {
        await closeDb();
    }
}

main().catch((error) => {
    console.error('Error en regularizacion:', error.message);
    process.exit(1);
});
