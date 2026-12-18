#requires -Version 7.3
param(
    [Parameter(Mandatory)][string]$Source,
    [string]$VulkanRoot = $env:VULKAN_SDK
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$sourceRoot = (Resolve-Path -LiteralPath $Source).Path
$build = Join-Path $PSScriptRoot '../build'
if (Test-Path -LiteralPath $build) { throw 'Build in a fresh working directory' }
$headers = (Resolve-Path -LiteralPath "$PSScriptRoot/../node_modules/node-api-headers").Path
$include = (Resolve-Path -LiteralPath "$VulkanRoot/include").Path
$library = (Resolve-Path -LiteralPath "$VulkanRoot/lib/vulkan-1.lib").Path
$configure = @(
    '-S', $sourceRoot, '-B', $build, '-G', 'Visual Studio 17 2022', '-A', 'x64',
    "-DVulkan_INCLUDE_DIR=$include", "-DVulkan_LIBRARY=$library",
    "-DSLANG_NODE_API_HEADERS=$headers",
    '-DSLANG_ENABLE_SLANGVM_NODE=ON', '-DSLANG_ENABLE_HGVM_EVENT_TRACKING=ON',
    '-DSLANG_RHI_ENABLE_VULKAN=ON', '-DSLANG_RHI_ENABLE_CUDA=OFF',
    '-DSLANG_ENABLE_SLANGI=ON', '-DSLANG_ENABLE_SLANG_GLSLANG=ON',
    # Keep the Windows runtime self-contained on a clean host.
    '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>',
    '-DSLANG_ENABLE_RELEASE_DEBUG_INFO=OFF', '-DSLANG_EXCLUDE_TINT=ON',
    '-DSLANG_EMBED_CORE_MODULE=ON', '-DSLANG_BUILD_MONOLITHIC_STANDARD_MODULE_LIBRARY=OFF',
    '-DSLANG_SLANG_LLVM_FLAVOR=DISABLE', '-DSLANG_ENABLE_TESTS=OFF',
    '-DSLANG_ENABLE_EXAMPLES=OFF', '-DSLANG_ENABLE_SLANGD=OFF'
)
cmake @configure
$targets = @(
    'slangi', 'slangvm-node', 'slang-rt', 'slang-glsl-module',
    'slang-neural-module', 'slang-numerics-modules', 'slang-functional-module',
    'slang-workgraph-module', 'slang-portable-raytracing-module', 'slang-collections-module'
)
# Strip checkout prefixes from compiler-generated __FILE__ literals. Keep the
# option scoped to this build and require the archive audit to check the result.
$previousCL = $env:CL
$previousPath = $env:PATH
try {
    $env:CL = "$previousCL " + '"/d1trimfile:' + $sourceRoot + '/"'
    # The core serialization test invokes spirv-opt from slang-bootstrap.
    # Build its plugin first and expose this build to the generator tools.
    cmake --build $build --config Release --target slang-glslang --parallel 4
    $bin = (Resolve-Path -LiteralPath (Join-Path $build 'Release/bin')).Path
    $env:PATH = "$bin;$previousPath"
    cmake --build $build --config Release --target @targets --parallel 4
} finally {
    $env:PATH = $previousPath
    $env:CL = $previousCL
}
