import { describe, it, expect } from 'vitest';
import {
    EMPLOYEE_REF_COLLECTIONS,
    normalizeCedula,
    extractEmployeeCedula,
    planEmployeeIdRegularization,
} from '../server/employee-id.js';

describe('server/employee-id', () => {
    describe('normalizeCedula', () => {
        it('elimina puntos, guiones, espacios y ceros a la izquierda', () => {
            expect(normalizeCedula('4.521.890')).toBe('4521890');
            expect(normalizeCedula(' 004-521-890 ')).toBe('4521890');
            expect(normalizeCedula(4521890)).toBe('4521890');
        });

        it('retorna cadena vacia para nulos, vacios o solo ceros', () => {
            expect(normalizeCedula('')).toBe('');
            expect(normalizeCedula(null)).toBe('');
            expect(normalizeCedula(undefined)).toBe('');
            expect(normalizeCedula('000000')).toBe('');
            expect(normalizeCedula('0000000')).toBe('');
            expect(normalizeCedula('SIN-DNI')).toBe('');
        });
    });

    describe('extractEmployeeCedula', () => {
        it('lee dni, ci, documento o cedula por prioridad', () => {
            expect(extractEmployeeCedula({ dni: '1.234.567' })).toBe('1234567');
            expect(extractEmployeeCedula({ ci: '00987654' })).toBe('987654');
            expect(extractEmployeeCedula({ documento: '555.111' })).toBe('555111');
            expect(extractEmployeeCedula({ cedula: '333222' })).toBe('333222');
            expect(extractEmployeeCedula({})).toBe('');
        });
    });

    describe('EMPLOYEE_REF_COLLECTIONS', () => {
        it('incluye las 7 colecciones con referencias a funcionarios', () => {
            expect(EMPLOYEE_REF_COLLECTIONS).toEqual([
                'ausencias',
                'comisiones',
                'descuentos',
                'salaries',
                'salaryCarryovers',
                'salaryHistory',
                'vales',
            ]);
        });
    });

    describe('planEmployeeIdRegularization', () => {
        it('planifica migraciones, omite ya normalizados y sin cedula valida', () => {
            const employees = [
                { _id: 'abc1', fullName: 'JUAN PEREZ', dni: '4.521.890', status: 'ACTIVO' },
                { _id: '1234567', fullName: 'MARIA LOPEZ', dni: '1234567', status: 'ACTIVO' },
                { _id: 'xyz0', fullName: 'SIN CEDULA', dni: '000000', status: 'INACTIVO' },
            ];

            const plan = planEmployeeIdRegularization(employees);

            expect(plan.migrations).toEqual([
                { oldId: 'abc1', newId: '4521890', fullName: 'JUAN PEREZ', status: 'ACTIVO' },
            ]);
            expect(plan.alreadyNormalized).toEqual([{ id: '1234567', fullName: 'MARIA LOPEZ' }]);
            expect(plan.skippedNoCedula).toEqual([
                { id: 'xyz0', fullName: 'SIN CEDULA', rawDni: '000000', status: 'INACTIVO' },
            ]);
            expect(plan.skippedDuplicates).toEqual([]);
            expect(plan.conflicts).toEqual([]);
        });

        it('en cedula duplicada ACTIVO vs INACTIVO asigna la cedula al ACTIVO y conserva el _id del INACTIVO', () => {
            const employees = [
                { _id: 'old-inactivo', fullName: 'LAURA GOMEZ', dni: '5123456', status: 'INACTIVO' },
                { _id: 'old-activo', fullName: 'LAURA GOMEZ ', dni: '5.123.456', status: 'ACTIVO' },
            ];

            const plan = planEmployeeIdRegularization(employees);

            expect(plan.migrations).toEqual([
                { oldId: 'old-activo', newId: '5123456', fullName: 'LAURA GOMEZ ', status: 'ACTIVO' },
            ]);
            expect(plan.skippedDuplicates).toEqual([
                {
                    id: 'old-inactivo',
                    cedula: '5123456',
                    fullName: 'LAURA GOMEZ',
                    status: 'INACTIVO',
                    reason: 'Cedula asignada al registro ACTIVO',
                },
            ]);
            expect(plan.conflicts).toEqual([]);
        });

        it('detecta conflicto critico si dos funcionarios ACTIVOS comparten la misma cedula', () => {
            const employees = [
                { _id: 'act-1', fullName: 'UNO', dni: '999888', status: 'ACTIVO' },
                { _id: 'act-2', fullName: 'DOS', dni: '999888', status: 'ACTIVO' },
            ];

            const plan = planEmployeeIdRegularization(employees);

            expect(plan.migrations).toEqual([]);
            expect(plan.conflicts).toHaveLength(1);
            expect(plan.conflicts[0].cedula).toBe('999888');
            expect(plan.conflicts[0].ids).toEqual(['act-1', 'act-2']);
        });

        it('si la cedula ya esta ocupada por un registro migrado, omite el duplicado restante', () => {
            const employees = [
                { _id: '5123456', fullName: 'LAURA GOMEZ', dni: '5123456', status: 'ACTIVO' },
                { _id: 'old-inactivo', fullName: 'LAURA GOMEZ', dni: '5123456', status: 'INACTIVO' },
            ];

            const plan = planEmployeeIdRegularization(employees);

            expect(plan.migrations).toEqual([]);
            expect(plan.alreadyNormalized).toEqual([{ id: '5123456', fullName: 'LAURA GOMEZ' }]);
            expect(plan.skippedDuplicates).toHaveLength(1);
            expect(plan.skippedDuplicates[0].id).toBe('old-inactivo');
        });
    });
});
