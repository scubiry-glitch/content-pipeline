import { Download } from 'lucide-react';
import { useState } from 'react';
import {
  exportTasksToCSV,
  exportAssetsToJSON,
  generateTaskReport,
} from '../utils/export';
import './ExportButton.css';

interface ExportButtonProps {
  type: 'tasks' | 'assets' | 'reports';
  data: unknown[];
  filename?: string;
}

export function ExportButton({ type, data, filename }: ExportButtonProps) {
  const [showMenu, setShowMenu] = useState(false);

  const handleExport = (format: string) => {
    switch (type) {
      case 'tasks':
        if (format === 'csv') {
          exportTasksToCSV(data as Parameters<typeof exportTasksToCSV>[0], filename);
        } else if (format === 'html') {
          generateTaskReport(data as Parameters<typeof generateTaskReport>[0], filename);
        }
        break;
      case 'assets':
        if (format === 'json') {
          exportAssetsToJSON(data as Parameters<typeof exportAssetsToJSON>[0], filename);
        }
        break;
    }
    setShowMenu(false);
  };

  const exportOptions = {
    tasks: [
      { key: 'csv', label: '导出为 CSV' },
      { key: 'html', label: '导出为 HTML报告' },
    ],
    assets: [
      { key: 'json', label: '导出为 JSON' },
    ],
    reports: [
      { key: 'csv', label: '导出为 CSV' },
      { key: 'html', label: '导出为 HTML' },
    ],
  };

  return (
    <div className="export-button-wrapper">
      <button
        className="export-btn" aria-expanded={showMenu}
        onClick={() => setShowMenu(!showMenu)}
      >
        <Download aria-hidden size={15} /> 导出
      </button>
      {showMenu && (
        <>
          <div className="export-overlay" onClick={() => setShowMenu(false)} />
          <div className="export-menu">
            {exportOptions[type].map((option) => (
              <button
                key={option.key}
                className="export-option"
                onClick={() => handleExport(option.key)}
              >
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
