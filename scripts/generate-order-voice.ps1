param([string]$OutputDirectory = (Join-Path $PSScriptRoot "../public/sounds"))

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$taskVoiceName = "Microsoft Sabina Desktop"
$taskClips = @(
  @{ File = "new-order.wav"; Text = "Nuevo pedido" },
  @{ File = "new-evidence.wav"; Text = "Nuevo comprobante por revisar" },
  @{ File = "pending-summary.wav"; Text = "Hay pedidos o comprobantes pendientes de revisar" }
)
$taskOutput = [System.IO.Path]::GetFullPath($OutputDirectory)
[System.IO.Directory]::CreateDirectory($taskOutput) | Out-Null
$taskSynthesizer = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if (-not ($taskSynthesizer.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Name -eq $taskVoiceName })) {
    throw "The local Spanish voice Microsoft Sabina Desktop is required. No remote synthesis is used."
  }
  $taskSynthesizer.SelectVoice($taskVoiceName)
  $taskSynthesizer.Rate = -1
  $taskSynthesizer.Volume = 90
  $taskFormat = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  foreach ($taskClip in $taskClips) {
    $taskTarget = Join-Path $taskOutput $taskClip.File
    $taskSynthesizer.SetOutputToWaveFile($taskTarget, $taskFormat)
    $taskSynthesizer.Speak($taskClip.Text)
    $taskSynthesizer.SetOutputToNull()
    Write-Output $taskTarget
  }
} finally {
  $taskSynthesizer.Dispose()
}
