$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$package = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json
$labels = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'package.nls.json') | ConvertFrom-Json
$target = Join-Path $PSScriptRoot "$($package.name)-$($package.version).vsix"

function Add-ArchiveText($Archive, $Name, $Content) {
    $writer = [System.IO.StreamWriter]::new($Archive.CreateEntry($Name).Open(), [System.Text.UTF8Encoding]::new($false))
    try { $writer.Write($Content) } finally { $writer.Dispose() }
}

$manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="$($package.name)" Version="$($package.version)" Publisher="$($package.publisher)" />
    <DisplayName>$([Security.SecurityElement]::Escape($labels.name))</DisplayName>
    <Description xml:space="preserve">$([Security.SecurityElement]::Escape($labels.description))</Description>
    <Categories>Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="$($package.engines.vscode)" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
"@
$types = @'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="vsixmanifest" ContentType="text/xml" />
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="md" ContentType="text/markdown" />
  <Default Extension="txt" ContentType="text/plain" />
</Types>
'@

$stream = [System.IO.File]::Create($target)
try {
    $archive = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        Add-ArchiveText $archive 'extension.vsixmanifest' $manifest
        Add-ArchiveText $archive '[Content_Types].xml' $types
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $PSScriptRoot 'LICENSE'), 'extension/LICENSE.txt')
        foreach ($file in 'package.json', 'package.nls.json', 'package.nls.zh-cn.json', 'README.md', 'src/extension.js', 'src/editing.js', 'src/drag.js', 'src/dropPlan.js', 'src/indent.js', 'src/linePaste.js', 'src/columns.js', 'src/cppLexer.js', 'src/cpp.js', 'src/generic.js') {
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path $PSScriptRoot $file), "extension/$file")
        }
    } finally { $archive.Dispose() }
} finally { $stream.Dispose() }
Write-Output $target
