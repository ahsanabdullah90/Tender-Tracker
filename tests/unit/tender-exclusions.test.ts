import { describe, it, expect } from 'vitest';
import {
  checkTenderExclusion,
  isRepairMaintenanceTitle,
  parseTenderValuePkr
} from '../../src/server/domain/tenderExclusions.js';

describe('operator exclusions (MATCH-12)', () => {
  it('reads estimated values in the formats the portals use', () => {
    expect(parseTenderValuePkr('PKR 40.00 million')).toBe(40_000_000);
    expect(parseTenderValuePkr('PKR 2,279.675 million')).toBeCloseTo(2_279_675_000);
    expect(parseTenderValuePkr('1.600 Million')).toBe(1_600_000);
    expect(parseTenderValuePkr('7,459,606/- Rupees')).toBe(7_459_606);
    expect(parseTenderValuePkr('Rs. 1,47,87,161 / Rs. 1,47,87,161 / Rs. 49,65,096')).toBe(14_787_161);
    expect(parseTenderValuePkr('PKR 795,516')).toBe(795_516);
    expect(parseTenderValuePkr('Various (Total across schemes approx 80M+ PKR)')).toBe(80_000_000);
    expect(parseTenderValuePkr('Ranges from 5 Million to 25 Million PKR per scheme')).toBe(25_000_000);
    expect(parseTenderValuePkr('Rs. 5 crore')).toBe(50_000_000);
    expect(parseTenderValuePkr('Rs. 25 lacs')).toBe(2_500_000);
    expect(parseTenderValuePkr('USD 1,800,000')).toBe(1_800_000 * 280);
    expect(parseTenderValuePkr('cost limit not exceeding Rs. 65 (Sixty Five) million')).toBe(65_000_000);
    expect(parseTenderValuePkr('Rs. 20,000,000 Approved')).toBe(20_000_000);
  });

  it('does not trust bare numbers, years or empty values', () => {
    expect(parseTenderValuePkr(null)).toBeNull();
    expect(parseTenderValuePkr('')).toBeNull();
    expect(parseTenderValuePkr('Not stated')).toBeNull();
    expect(parseTenderValuePkr('Lot 3, 120 items')).toBeNull();
    expect(parseTenderValuePkr('PKR, valid for 2026')).toBeNull();
  });

  it('treats repair, renovation and rehabilitation works as M&R, but not O&M or supply with maintenance', () => {
    expect(isRepairMaintenanceTitle('Repair & Maintenance of Flat No. A-06 at NED Staff Colony')).toBe(true);
    expect(isRepairMaintenanceTitle('REPAIR /RENOVATION OF BALA DHAKA GOVRNMENT BOYS MIDDLE SCHOOL')).toBe(true);
    expect(isRepairMaintenanceTitle('Renovation of Outdoor Canteen Near Bhola Cafe UET, Lahore.')).toBe(true);
    expect(isRepairMaintenanceTitle('M&R of district roads')).toBe(true);
    expect(isRepairMaintenanceTitle('Rehabilitation of water supply scheme')).toBe(true);
    expect(isRepairMaintenanceTitle('OPERATION, MAINTENANCE & TECHNICAL SUPPORT OF SOLID WASTE TREATMENT')).toBe(false);
    expect(isRepairMaintenanceTitle('SUPPLY, INSTALLATION, COMMISSIONING & MAINTENANCE OF PACS SYSTEM')).toBe(false);
    expect(isRepairMaintenanceTitle('Digital skills training for 7,000 youth')).toBe(false);
  });

  it('keeps consultancy, monitoring, study, training and new construction that only mention repair (D3-3)', () => {
    for (const title of [
      'Third party monitoring of rehabilitation of schools',
      'Consultancy services for renovation of government buildings',
      'Feasibility study for rehabilitation of water supply scheme',
      'Training on repair and maintenance of solar systems',
      'Design and supervision of repair works at university campus',
      'Construction and rehabilitation of rural roads',
      'Supply and installation of equipment and repair of old units'
    ]) {
      expect(isRepairMaintenanceTitle(title), title).toBe(false);
    }
    expect(isRepairMaintenanceTitle('Repair and construction of boundary wall')).toBe(true);
    expect(isRepairMaintenanceTitle('Rehabilitation of school buildings, Phase 2')).toBe(true);
  });

  it('excludes M&R titles and values of PKR 25M or less, and keeps unknown values', () => {
    expect(checkTenderExclusion({ title: 'Repair of school building' })?.reason).toBe('repair_maintenance');
    expect(checkTenderExclusion({ title: 'Solar panels', estimatedValue: 'PKR 3.91M (3,913,000)' })).toEqual({
      reason: 'under_value',
      detail: 'Estimated PKR 3.9M, at or below PKR 25M'
    });
    expect(checkTenderExclusion({ title: 'Solar park', estimatedValue: 'PKR 25 million' })?.reason).toBe('under_value');
    expect(checkTenderExclusion({ title: 'Solar park', estimatedValue: 'PKR 25.5 million' })).toBeNull();
    expect(checkTenderExclusion({ title: 'Consultancy for TEVTA', estimatedValue: null })).toBeNull();
  });
});
