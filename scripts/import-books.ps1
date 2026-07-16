param(
  [string]$BooksDir = "book",
  [string]$OutputDir = "data/processed",
  [string]$TempDir = "tmp/import",
  [int]$Dpi = 180,
  [int]$MaxBooks = 0,
  [int]$MaxPages = 0,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$Root = (Resolve-Path ".").Path
$BooksPath = (Resolve-Path $BooksDir).Path
$OutputPath = Join-Path $Root $OutputDir
$TempPath = Join-Path $Root $TempDir
$PopplerBin = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin"
$PdfInfo = Join-Path $PopplerBin "pdfinfo.exe"
$PdfToPpm = Join-Path $PopplerBin "pdftoppm.exe"

if (!(Test-Path $PdfInfo) -or !(Test-Path $PdfToPpm)) {
  throw "Poppler was not found at $PopplerBin"
}

New-Item -ItemType Directory -Force $OutputPath | Out-Null
New-Item -ItemType Directory -Force $TempPath | Out-Null

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:AsTaskGeneric = (
  [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq "AsTask" -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 } |
    Select-Object -First 1
)

function Await-Op($Operation, [Type]$ResultType) {
  $task = $script:AsTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.Wait()
  $task.Result
}

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

$script:OcrEngines = @{
  "en-US" = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new("en-US"))
  "zh-Hans-CN" = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new("zh-Hans-CN"))
}

function Read-OcrText([string]$ImagePath, [string]$LanguageTag) {
  $engine = $script:OcrEngines[$LanguageTag]
  if ($null -eq $engine) {
    throw "Windows OCR language is not available: $LanguageTag"
  }

  $file = Await-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
  $stream = Await-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    return ($result.Text -replace "\s+", " ").Trim()
  }
  finally {
    $stream.Dispose()
  }
}

function Count-Matches([string]$Text, [string]$Pattern) {
  if ([string]::IsNullOrWhiteSpace($Text)) { return 0 }
  return ([regex]::Matches($Text, $Pattern)).Count
}

function Get-Sha1Short([string]$Text) {
  $sha = [System.Security.Cryptography.SHA1]::Create()
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
  $hash = $sha.ComputeHash($bytes)
  return (($hash | ForEach-Object { $_.ToString("x2") }) -join "").Substring(0, 8)
}

function Get-BookTitle([System.IO.FileInfo]$Pdf) {
  $parent = $Pdf.Directory.Name
  $stem = [System.IO.Path]::GetFileNameWithoutExtension($Pdf.Name)
  $cleanStem = $stem -replace "^\d+[\.-]?", ""
  $cleanStem = $cleanStem.Trim()

  if ($cleanStem.Length -ge 2) { return $cleanStem }

  $parts = $parent -split "[\.\s]+"
  $cleanParent = ($parts | Where-Object { $_ -and ($_ -notmatch "^\d+$") } | Select-Object -Last 1)
  if ($cleanParent -and $cleanParent.Length -ge 2) { return $cleanParent.Trim() }

  return $stem
}

function Get-Level([System.IO.FileInfo]$Pdf) {
  $relative = $Pdf.FullName.Substring($BooksPath.Length).TrimStart("\", "/")
  $top = ($relative -split "[\\/]")[0]
  if ($top -match "^(\d+)") {
    return [int]$Matches[1]
  }
  return $null
}

function Get-PdfPageCount([string]$PdfPath) {
  $info = & $PdfInfo $PdfPath
  $line = $info | Where-Object { $_ -match "^Pages:\s+(\d+)" } | Select-Object -First 1
  if ($line -match "^Pages:\s+(\d+)") { return [int]$Matches[1] }
  throw "Could not read page count for $PdfPath"
}

function Write-JsonFile($Value, [string]$Path, [int]$Depth = 8) {
  $json = $Value | ConvertTo-Json -Depth $Depth
  $encoding = [System.Text.UTF8Encoding]::new($false)
  [System.IO.File]::WriteAllText($Path, $json, $encoding)
}

function Get-Section([string]$Text, [string]$LanguageTag, [int]$PageNumber, [int]$PageCount) {
  if ([string]::IsNullOrWhiteSpace($Text) -or $Text.Length -lt 20) { return "blank" }

  $lower = $Text.ToLowerInvariant()
  $cjkCount = Count-Matches $Text "\p{IsCJKUnifiedIdeographs}"

  if ($lower -match "working with language|before reading|after reading|activities|chapter \d+ .*(true|false|questions|answers|remember)|check your answers|who said these words|find answers") {
    return "exercise"
  }
  if ($lower -match "isbn|published by|copyright|university press|registered trademark|www\.fltrp") {
    return "front_matter"
  }
  if ($PageNumber -le 3 -and $Text.Length -lt 400) {
    return "front_matter"
  }
  if ($PageNumber -ge ($PageCount - 1) -and $Text.Length -lt 500) {
    return "back_matter"
  }
  if ($LanguageTag -eq "zh-Hans-CN" -or $cjkCount -gt 30) {
    return "chinese_translation"
  }
  return "story"
}

function Select-BestOcr([string]$EnglishText, [string]$ChineseText) {
  $englishLetters = Count-Matches $EnglishText "[A-Za-z]"
  $englishCjk = Count-Matches $EnglishText "\p{IsCJKUnifiedIdeographs}"
  $chineseLetters = Count-Matches $ChineseText "[A-Za-z]"
  $chineseCjk = Count-Matches $ChineseText "\p{IsCJKUnifiedIdeographs}"

  if ($chineseCjk -gt 25 -and $chineseCjk -gt ($englishLetters / 4)) {
    return @{
      language = "zh-Hans-CN"
      text = $ChineseText
      confidenceHint = @{
        englishLetters = $englishLetters
        englishCjk = $englishCjk
        chineseLetters = $chineseLetters
        chineseCjk = $chineseCjk
      }
    }
  }

  return @{
    language = "en-US"
    text = $EnglishText
    confidenceHint = @{
      englishLetters = $englishLetters
      englishCjk = $englishCjk
      chineseLetters = $chineseLetters
      chineseCjk = $chineseCjk
    }
  }
}

$pdfs = Get-ChildItem $BooksPath -Recurse -File -Filter "*.pdf" | Sort-Object FullName
if ($MaxBooks -gt 0) {
  $pdfs = $pdfs | Select-Object -First $MaxBooks
}

$manifest = @()
$index = 0
foreach ($pdf in $pdfs) {
  $index += 1
  $level = Get-Level $pdf
  $title = Get-BookTitle $pdf
  $hash = Get-Sha1Short $pdf.FullName
  $bookId = "book_$hash"
  $jsonPath = Join-Path $OutputPath "$bookId.json"

  if ((Test-Path $jsonPath) -and !$Force) {
    Write-Host "[$index/$($pdfs.Count)] Skip existing: $title"
    $manifest += [ordered]@{
      id = $bookId
      title = $title
      level = $level
      sourcePdf = $pdf.FullName
      json = $jsonPath
      skipped = $true
    }
    continue
  }

  Write-Host "[$index/$($pdfs.Count)] OCR: $title"
  $pageCount = Get-PdfPageCount $pdf.FullName
  $pagesToRead = $pageCount
  if ($MaxPages -gt 0 -and $MaxPages -lt $pageCount) {
    $pagesToRead = $MaxPages
  }

  $bookTemp = Join-Path $TempPath $bookId
  New-Item -ItemType Directory -Force $bookTemp | Out-Null
  $prefix = Join-Path $bookTemp "page"

  & $PdfToPpm -f 1 -l $pagesToRead -r $Dpi -png $pdf.FullName $prefix

  $pageObjects = @()
  $imageFiles = Get-ChildItem $bookTemp -File -Filter "page-*.png" | Sort-Object Name
  foreach ($image in $imageFiles) {
    if ($image.Name -match "page-(\d+)\.png") {
      $pageNumber = [int]$Matches[1]
    }
    else {
      $pageNumber = $pageObjects.Count + 1
    }

    Write-Host "  page $pageNumber/$pagesToRead"
    $en = Read-OcrText $image.FullName "en-US"
    $zh = Read-OcrText $image.FullName "zh-Hans-CN"
    $best = Select-BestOcr $en $zh
    $section = Get-Section $best.text $best.language $pageNumber $pageCount

    $pageObjects += [ordered]@{
      page = $pageNumber
      section = $section
      language = $best.language
      text = $best.text
      englishText = $en
      chineseText = $zh
      metrics = $best.confidenceHint
    }
  }

  $storyText = ($pageObjects | Where-Object { $_.section -eq "story" } | ForEach-Object { $_.text }) -join "`n`n"
  $exerciseText = ($pageObjects | Where-Object { $_.section -eq "exercise" } | ForEach-Object { $_.text }) -join "`n`n"

  $book = [ordered]@{
    id = $bookId
    title = $title
    level = $level
    sourcePdf = $pdf.FullName
    pageCount = $pageCount
    processedPageCount = $pagesToRead
    generatedAt = (Get-Date).ToString("o")
    sections = [ordered]@{
      storyText = $storyText
      exerciseText = $exerciseText
    }
    pages = $pageObjects
  }

  Write-JsonFile $book $jsonPath 12

  $manifest += [ordered]@{
    id = $bookId
    title = $title
    level = $level
    sourcePdf = $pdf.FullName
    json = $jsonPath
    pageCount = $pageCount
    processedPageCount = $pagesToRead
    storyPages = @($pageObjects | Where-Object { $_.section -eq "story" }).Count
    exercisePages = @($pageObjects | Where-Object { $_.section -eq "exercise" }).Count
  }
}

$manifestObject = [ordered]@{
  generatedAt = (Get-Date).ToString("o")
  booksDir = $BooksPath
  outputDir = $OutputPath
  totalBooks = @($manifest).Count
  books = $manifest
}

Write-JsonFile $manifestObject (Join-Path $OutputPath "manifest.json") 8
Write-Host "Done. Wrote $OutputPath"
