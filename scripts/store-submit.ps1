<#
  Gets a Microsoft Store update ready to submit, so all that is left is pasting and clicking.

    1. Opens Emargy Mail's page in Partner Center in your browser.
    2. Opens File Explorer with the Store package (release\Emargy-Mail-Store-<version>.appx) selected,
       ready to drag onto the Packages page.
    3. Copies each text from docs\store-listing.md to the clipboard in turn (English "What's new",
       English description, Arabic "What's new", Arabic description): paste it, come back, press Enter.

  Double-click scripts\store-submit.cmd, or run:  npm run store:submit
  -DryRun prints what it would do and copies nothing.
#>
param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$storeId = '9P80CNCHC1QX'
$partnerCenter = "https://partner.microsoft.com/dashboard/products/$storeId/overview"

$version = (Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json).version
$appx = Join-Path $root "release\Emargy-Mail-Store-$version.appx"
$listing = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'docs\store-listing.md')

# Arabic labels as escapes, so this file stays plain ASCII and Windows PowerShell 5.1 reads it right.
$arDescription = [regex]::Unescape('\u0627\u0644\u0648\u0635\u0641')        # "the description"
$arWhatsNew = [regex]::Unescape('\u0645\u0627 \u0627\u0644\u062c\u062f\u064a\u062f') # "what's new"

function Get-Section([string]$text, [string]$startHeading, [string]$endHeading) {
  $start = $text.IndexOf($startHeading)
  if ($start -lt 0) { throw "Heading '$startHeading' not found in docs\store-listing.md." }
  $end = if ($endHeading) { $text.IndexOf($endHeading, $start) } else { $text.Length }
  if ($end -lt 0) { $end = $text.Length }
  return $text.Substring($start, $end - $start)
}

function Get-InlineValue([string]$section, [string]$label) {
  $match = [regex]::Match($section, '(?m)^\*\*' + [regex]::Escape($label) + ':\*\*[ \t]*(.+)$')
  if (-not $match.Success) { throw "'$label' not found in docs\store-listing.md." }
  return $match.Groups[1].Value.Trim()
}

function Get-BlockValue([string]$section, [string]$label) {
  # The text under a "**Label:**" line, up to the next "**...:**" line.
  $match = [regex]::Match($section, '(?ms)^\*\*' + [regex]::Escape($label) + ':\*\*[ \t]*\r?\n(.+?)(?=^\*\*[^\r\n]+:\*\*)')
  if (-not $match.Success) { throw "'$label' not found in docs\store-listing.md." }
  return (($match.Groups[1].Value.Trim()) -split '\r?\n') -join "`r`n"
}

$english = Get-Section $listing '## English' '## Arabic'
$arabic = Get-Section $listing '## Arabic' '## Screenshots'
$texts = @(
  @{ Where = 'English (en-us) > What''s new in this version'; Text = Get-InlineValue $english 'What''s new in this version' },
  @{ Where = 'English (en-us) > Description'; Text = Get-BlockValue $english 'Description' },
  @{ Where = 'Arabic (ar) > What''s new in this version'; Text = Get-InlineValue $arabic $arWhatsNew },
  @{ Where = 'Arabic (ar) > Description'; Text = Get-BlockValue $arabic $arDescription }
)
foreach ($t in $texts) {
  if ($t.Text.Length -gt 10000) { throw "$($t.Where) is longer than the Store allows." }
  if ($t.Where -like '*What*' -and $t.Text.Length -gt 1500) { throw "$($t.Where) is $($t.Text.Length) characters; the Store allows 1500." }
}

Write-Host ''
Write-Host "Emargy Mail $version - Microsoft Store update" -ForegroundColor Cyan
Write-Host ''

if (-not (Test-Path $appx)) {
  Write-Host "The Store package is missing: $appx" -ForegroundColor Red
  Write-Host 'Build it first with:  npm run dist:store'
  if (-not $DryRun) { exit 1 }
} else {
  $sizeMb = [math]::Round((Get-Item $appx).Length / 1MB, 1)
  Write-Host "Package: $appx ($sizeMb MB)"
}

Write-Host ''
Write-Host 'Step 1. Partner Center opens in your browser. Sign in if asked, then press "Start update".'
if ($DryRun) { Write-Host "  (dry run) would open $partnerCenter" } else { Start-Process $partnerCenter }
Read-Host '        Press Enter when you see the submission page'

Write-Host ''
Write-Host 'Step 2. Open "Packages". File Explorer opens with the package selected: drag it onto the page.'
Write-Host '        Wait for "Validated", remove the older package from the list, then press Save.'
if (-not $DryRun -and (Test-Path $appx)) { Start-Process explorer.exe "/select,`"$appx`"" }
Read-Host '        Press Enter when the package is saved'

Write-Host ''
Write-Host 'Step 3. Open "Store listings". Each text below is copied for you: paste it (Ctrl+V) where shown.'
$n = 0
foreach ($t in $texts) {
  $n++
  if ($DryRun) {
    Write-Host ''
    Write-Host "  ($n/$($texts.Count)) $($t.Where) - $($t.Text.Length) characters:" -ForegroundColor Yellow
    Write-Host $t.Text
  } else {
    Set-Clipboard -Value $t.Text
    Write-Host ''
    Write-Host "  ($n/$($texts.Count)) Copied. Paste into: $($t.Where)" -ForegroundColor Yellow
    Read-Host '        Press Enter for the next one'
  }
}

Write-Host ''
Write-Host 'Step 4. Press Save on each language, check "Submission options" still explains runFullTrust,'
Write-Host '        then press "Submit to the Store". Certification usually takes a few hours to 3 days.'
Write-Host ''
if (-not $DryRun) { Read-Host 'Press Enter to close' }
