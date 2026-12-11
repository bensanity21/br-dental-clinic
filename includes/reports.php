<?php
// includes/reports.php - Report definitions shared by the viewer and file exports
// ============================================================
// Each report returns the same shape so the browser can render any of them
// without a branch per type:
//   ['title' => string, 'headers' => string[], 'rows' => array[], 'totals' => ?array]
// Keeping the column names here means the PDF/CSV/table output can never drift
// away from the query.

require_once __DIR__ . '/db.php';

/**
 * One report. Every report returns the same shape:
 *   ['title' => string, 'headers' => string[], 'rows' => array[], 'totals' => ?array]
 * so the viewer and the Excel/PDF exports can show any report without a
 * branch per type.
 */
interface Report
{
    public function title(): string;

    /** @return array{title:string,headers:string[],rows:array[],totals:?array} */
    public function build(PDO $pdo, string $from, string $to): array;
}

final class AppointmentsByStatusReport implements Report
{
    public function title(): string { return 'Appointments Summary by Status'; }

    public function build(PDO $pdo, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT status, COUNT(*) AS total
            FROM appointments
            WHERE appointment_date BETWEEN ? AND ?
            GROUP BY status
            ORDER BY FIELD(status, 'Pending','Approved','Rescheduled','Completed','Cancelled','No-show')
        ");
        $stmt->execute([$from, $to]);
        return [
            'title'   => $this->title(),
            'headers' => ['Status', 'Appointments'],
            'rows'    => $stmt->fetchAll(),
            'totals'  => ['label' => 'Total appointments', 'column' => 'total'],
        ];
    }
}

final class AppointmentsPerServiceReport implements Report
{
    public function title(): string { return 'Appointments per Service'; }

    public function build(PDO $pdo, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT s.service_name, COUNT(a.id) AS total
            FROM services s
            LEFT JOIN appointments a
                   ON a.service_id = s.id AND a.appointment_date BETWEEN ? AND ?
            WHERE a.id IS NOT NULL
            GROUP BY s.id, s.service_name
            ORDER BY total DESC, s.service_name ASC
        ");
        $stmt->execute([$from, $to]);
        return [
            'title'   => $this->title(),
            'headers' => ['Service', 'Appointments'],
            'rows'    => $stmt->fetchAll(),
            'totals'  => ['label' => 'Total appointments', 'column' => 'total'],
        ];
    }
}

final class AppointmentsPerDentistReport implements Report
{
    public function title(): string { return 'Appointments per Dentist'; }

    public function build(PDO $pdo, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT d.full_name, COUNT(a.id) AS total
            FROM dentists d
            LEFT JOIN appointments a
                   ON a.dentist_id = d.id AND a.appointment_date BETWEEN ? AND ?
            WHERE a.id IS NOT NULL
            GROUP BY d.id, d.full_name
            ORDER BY total DESC, d.full_name ASC
        ");
        $stmt->execute([$from, $to]);
        return [
            'title'   => $this->title(),
            'headers' => ['Dentist', 'Appointments'],
            'rows'    => $stmt->fetchAll(),
            'totals'  => ['label' => 'Total appointments', 'column' => 'total'],
        ];
    }
}

final class NewPatientsReport implements Report
{
    public function title(): string { return 'New Patients Registered'; }

    public function build(PDO $pdo, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT COALESCE(patient_code, CAST(id AS CHAR)) AS id, full_name, email, created_at
            FROM users
            WHERE role = 'patient' AND DATE(created_at) BETWEEN ? AND ?
            ORDER BY created_at DESC
        ");
        $stmt->execute([$from, $to]);
        $rows = $stmt->fetchAll();
        return [
            'title'   => $this->title(),
            'headers' => ['Patient ID', 'Full Name', 'Email', 'Registered'],
            'rows'    => $rows,
            'totals'  => ['label' => 'Total new patients', 'count' => count($rows)],
        ];
    }
}

final class CancellationsReport implements Report
{
    public function title(): string { return 'Cancelled / No-show Appointments'; }

    public function build(PDO $pdo, string $from, string $to): array
    {
        $stmt = $pdo->prepare("
            SELECT status, COUNT(*) AS total
            FROM appointments
            WHERE appointment_date BETWEEN ? AND ? AND status IN ('Cancelled', 'No-show')
            GROUP BY status
            ORDER BY FIELD(status, 'Cancelled','No-show')
        ");
        $stmt->execute([$from, $to]);
        return [
            'title'   => $this->title(),
            'headers' => ['Status', 'Appointments'],
            'rows'    => $stmt->fetchAll(),
            'totals'  => ['label' => 'Total cancelled / no-show', 'column' => 'total'],
        ];
    }
}

/**
 * The list of available reports (Open/Closed Principle): adding a report is a
 * new Report class plus one register() line; existing reports are not edited.
 */
final class ReportRegistry
{
    /** @var array<string, Report> */
    private array $reports = [];

    public function register(string $type, Report $report): void
    {
        $this->reports[$type] = $report;
    }

    public function has(mixed $type): bool
    {
        return is_string($type) && isset($this->reports[$type]);
    }

    /** @return array{title:string,headers:string[],rows:array[],totals:?array} */
    public function build(PDO $pdo, string $type, string $from, string $to): array
    {
        if (!$this->has($type)) {
            throw new InvalidArgumentException('Invalid report type.');
        }
        return $this->reports[$type]->build($pdo, $from, $to);
    }
}

/** The clinic's reports, registered once. */
function reportRegistry(): ReportRegistry
{
    static $registry = null;
    if ($registry === null) {
        $registry = new ReportRegistry();
        $registry->register('appointments', new AppointmentsByStatusReport());
        $registry->register('services', new AppointmentsPerServiceReport());
        $registry->register('dentists', new AppointmentsPerDentistReport());
        $registry->register('patients', new NewPatientsReport());
        $registry->register('cancellations', new CancellationsReport());
    }
    return $registry;
}

/**
 * Build one report for a date range.
 *
 * @return array{title:string,headers:string[],rows:array[],totals:?array}
 */
function buildReport(PDO $pdo, string $type, string $from, string $to): array {
    return reportRegistry()->build($pdo, $type, $from, $to);
}

/**
 * Human-readable cell value, used by the CSV writer.
 */
function reportCell($value): string {
    if ($value === null) return '';
    $text = (string)$value;

    // Spreadsheet programs may evaluate cells that begin with formula
    // operators, including when the operator follows leading whitespace.
    // Prefix those values with an apostrophe so exported patient-controlled
    // names and email addresses open as text instead of formulas.
    if (preg_match('/^[\t\r\n]/', $text) || preg_match('/^[\x00-\x20]*[=+\-@]/', $text)) {
        return "'" . $text;
    }

    return $text;
}
