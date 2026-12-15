import { execFile } from "node:child_process";
import type { LabelPrinter } from "@/application/ports";

/**
 * Raw ZPL to a Windows print queue (a Zebra plugged in by USB to the PC that runs Atlas).
 * The server runs in WSL or on Windows; powershell.exe writes the bytes with the winspool API
 * as a RAW document, so the driver does not touch the ZPL. The ZPL travels base64 on stdin.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$queue = $env:ATLAS_PRINT_QUEUE
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class AtlasRawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern int StartDocPrinter(IntPtr h, int l, DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static string Send(string queue, byte[] b, string doc) {
    IntPtr h;
    if (!OpenPrinter(queue, out h, IntPtr.Zero)) return "NO_QUEUE";
    try {
      if (StartDocPrinter(h, 1, new DOCINFO { pDocName = doc, pDataType = "RAW" }) == 0) return "START_FAILED";
      StartPagePrinter(h);
      int w; bool ok = WritePrinter(h, b, b.Length, out w);
      EndPagePrinter(h); EndDocPrinter(h);
      return ok && w == b.Length ? "OK" : "WRITE_FAILED";
    } finally { ClosePrinter(h); }
  }
}
"@
$p = Get-Printer -Name $queue -ErrorAction SilentlyContinue
if (-not $p) { Write-Output 'NO_QUEUE'; exit 2 }
if ($p.PrinterStatus -in @('Offline', 'Error', 'PaperOut', 'Paused')) { Write-Output "STATUS_$($p.PrinterStatus)"; exit 3 }
# A job older than 2 minutes still in the queue = the queue is not moving; a new ticket would only
# wait behind it (and be recorded as printed). Report it instead.
$old = Get-PrintJob -PrinterName $queue -ErrorAction SilentlyContinue | Where-Object { $_.SubmittedTime -lt (Get-Date).AddMinutes(-2) } | Sort-Object SubmittedTime | Select-Object -First 1
if ($old) { Write-Output ("QUEUE_STUCK " + $old.SubmittedTime.ToString('yyyy-MM-dd HH:mm')); exit 5 }
$r = [AtlasRawPrint]::Send($queue, $bytes, $env:ATLAS_PRINT_DOC)
Write-Output $r
if ($r -ne 'OK') { exit 4 }
`;

/** UTF-16LE base64, the form powershell.exe -EncodedCommand takes. */
const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

export class WindowsQueueZplPrinter implements LabelPrinter {
  readonly name: string;

  constructor(
    private readonly queue: string,
    private readonly timeoutMs = 30_000,
    private readonly powershell = process.env.ATLAS_POWERSHELL ?? "powershell.exe",
  ) {
    this.name = queue;
  }

  send(zpl: string, docName = "Atlas ticket"): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.powershell,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", ENCODED],
        {
          timeout: this.timeoutMs,
          windowsHide: true,
          env: {
            ...process.env,
            ATLAS_PRINT_QUEUE: this.queue,
            ATLAS_PRINT_DOC: docName,
            // WSL hands these variables to the Windows process.
            WSLENV: [process.env.WSLENV, "ATLAS_PRINT_QUEUE", "ATLAS_PRINT_DOC"]
              .filter(Boolean)
              .join(":"),
          },
        },
        (err, stdout, stderr) => {
          const out = stdout.trim().split(/\r?\n/).pop() ?? "";
          if (!err && out === "OK") return resolve();
          reject(
            new Error(`Windows queue "${this.queue}": ${out || err?.message} ${stderr.trim()}`),
          );
        },
      );
      child.stdin?.end(Buffer.from(zpl, "utf8").toString("base64"));
    });
  }
}
