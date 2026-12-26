# Ventana de escritorio

`ElManantial.cs` abre el sistema en una ventana propia de Windows, sin navegador, usando WebView2.

Los ejecutables no se versionan. Para armarla:

1. Descargar el paquete [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2) de NuGet.
2. Copiar en esta carpeta `Microsoft.Web.WebView2.Core.dll`, `Microsoft.Web.WebView2.WinForms.dll` y `WebView2Loader.dll` (x64).
3. Ejecutar `COMPILAR.bat`.
