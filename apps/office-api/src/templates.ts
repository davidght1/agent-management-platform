import type { OfficeTemplate } from '@amp/office-contracts';
export const templates: Record<OfficeTemplate, { name: string; role: string }[]> = {
  blank: [],
  'log-monitor': [
    { name: 'Logs Computers', role: 'Computer log analyst' },
    { name: 'Server Logs', role: 'Server log specialist' },
    { name: 'Error Analysis', role: 'Error investigator' },
    { name: 'Statistics', role: 'Statistics and reporting' },
    { name: 'Testing', role: 'Quality assurance' },
  ],
  deployment: [
    { name: 'Backend Agent', role: 'Backend engineer' },
    { name: 'Windows Agent', role: 'Windows specialist' },
    { name: 'Testing Agent', role: 'Quality assurance' },
    { name: 'Security Agent', role: 'Security reviewer' },
  ],
  inventory: [
    { name: 'Barcode Agent', role: 'Barcode specialist' },
    { name: 'Stock Agent', role: 'Stock operations' },
    { name: 'Receiving Agent', role: 'Receiving operations' },
    { name: 'Database Agent', role: 'Database engineer' },
    { name: 'Frontend Agent', role: 'Frontend engineer' },
  ],
};
export const workerColors = ['#7c6ee7', '#32a58b', '#d89a42', '#5d93d5', '#d77b98', '#85965a'];
