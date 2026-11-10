import type { OfficeTemplate } from '@amp/office-contracts';
export const templates: Record<OfficeTemplate, { name: string; role: string; department: string }[]> = {
  blank: [],
  'log-monitor': [
    { name: 'Logs Computers', role: 'Computer log analyst', department: 'Data & Analytics' },
    { name: 'Server Logs', role: 'Server log specialist', department: 'Operations' },
    { name: 'Error Analysis', role: 'Error investigator', department: 'Engineering' },
    { name: 'Statistics', role: 'Statistics and reporting', department: 'Data & Analytics' },
    { name: 'Testing', role: 'Quality assurance', department: 'Quality Assurance' },
  ],
  deployment: [
    { name: 'Backend Agent', role: 'Backend engineer', department: 'Engineering' },
    { name: 'Windows Agent', role: 'Windows specialist', department: 'Engineering' },
    { name: 'Testing Agent', role: 'Quality assurance', department: 'Quality Assurance' },
    { name: 'Security Agent', role: 'Security reviewer', department: 'Security' },
  ],
  inventory: [
    { name: 'Barcode Agent', role: 'Barcode specialist', department: 'Engineering' },
    { name: 'Stock Agent', role: 'Stock operations', department: 'Operations' },
    { name: 'Receiving Agent', role: 'Receiving operations', department: 'Operations' },
    { name: 'Database Agent', role: 'Database engineer', department: 'Data & Analytics' },
    { name: 'Frontend Agent', role: 'Frontend engineer', department: 'Engineering' },
  ],
};
export const workerColors = ['#7c6ee7', '#32a58b', '#d89a42', '#5d93d5', '#d77b98', '#85965a'];
