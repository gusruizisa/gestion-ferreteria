// El Manantial - ventana propia del sistema.
//
// Muestra el sistema en su propia ventana, sin navegador. Usa WebView2, que ya
// viene con Windows 11. Hay dos formas de usarla:
//
//  - En la PC que tiene los datos: no hay que configurar nada. Si el sistema no
//    esta andando, hace la copia de seguridad y lo arranca escondido.
//  - En las otras PCs: al lado del .exe va un archivo direccion.txt. Lo arma
//    node src/otra-pc.js, con dos lineas: la direccion (https://192.168.0.15:4322) y la
//    huella del certificado de la PC principal. Si el que contesta no tiene esa
//    huella, no es ella: no se entra. Con el tunel (https://stock.tudominio.com)
//    va solo la direccion.
//
// Se compila con COMPILAR.bat (usa el compilador que ya trae Windows).

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("El Manantial")]
[assembly: AssemblyProduct("El Manantial - Control de Stock")]
[assembly: AssemblyVersion("1.1.0.0")]

static class Programa
{
    public const string Nombre = "El Manantial - Control de Stock";
    public static readonly string Carpeta = AppDomain.CurrentDomain.BaseDirectory;
    public static readonly string CarpetaApp = Path.GetFullPath(Path.Combine(Carpeta, ".."));
    public static string Direccion;
    public static string Huella = "";
    public static bool EsServidor;
    public static CoreWebView2Environment Entorno;

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        LeerDireccion();
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        ServicePointManager.ServerCertificateValidationCallback = delegate(object s, X509Certificate c, X509Chain cadena, SslPolicyErrors errores)
        {
            return errores == SslPolicyErrors.None || EsLaPrincipal(c);
        };

        // Una sola ventana por direccion: el segundo doble clic trae la que ya esta.
        string marca = "ElManantial_" + Math.Abs(Direccion.GetHashCode());
        bool primera;
        using (var aviso = new EventWaitHandle(false, EventResetMode.AutoReset, marca, out primera))
        {
            if (!primera) { aviso.Set(); return; }
            var principal = new Principal();
            var hilo = new Thread(delegate()
            {
                while (true)
                {
                    aviso.WaitOne();
                    try { principal.BeginInvoke(new Action(principal.Traer)); } catch (InvalidOperationException) { }
                }
            });
            hilo.IsBackground = true;
            hilo.Start();
            Application.Run(principal);
        }
    }

    static void LeerDireccion()
    {
        string archivo = Path.Combine(Carpeta, "direccion.txt");
        string[] lineas = File.Exists(archivo) ? File.ReadAllLines(archivo) : new string[0];
        string texto = lineas.Length > 0 ? lineas[0].Trim() : "";
        if (lineas.Length > 1) Huella = lineas[1].Replace(":", "").Replace(" ", "").Trim();
        Uri uri;
        if (Uri.TryCreate(texto, UriKind.Absolute, out uri) && (uri.Scheme == "http" || uri.Scheme == "https"))
        {
            Direccion = uri.GetLeftPart(UriPartial.Authority);
            return;
        }
        string puerto = Environment.GetEnvironmentVariable("PORT");
        Direccion = "http://localhost:" + (string.IsNullOrEmpty(puerto) ? "4321" : puerto);
        EsServidor = true;
    }

    /// <summary>El certificado es el de la PC principal, el que se anoto al preparar esta.</summary>
    public static bool EsLaPrincipal(X509Certificate c)
    {
        if (c == null || Huella.Length != 64) return false;
        using (var sha = SHA256.Create())
            return string.Equals(BitConverter.ToString(sha.ComputeHash(c.GetRawCertData())).Replace("-", ""), Huella, StringComparison.OrdinalIgnoreCase);
    }

    public static Icon Icono()
    {
        return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    }
}

/// <summary>Lo comun a la ventana principal y a las de impresion.</summary>
class Ventana : Form
{
    protected readonly WebView2 Vista = new WebView2();

    protected Ventana()
    {
        Text = Programa.Nombre;
        Icon = Programa.Icono();
        BackColor = Color.White;
        StartPosition = FormStartPosition.CenterScreen;
        Vista.Dock = DockStyle.Fill;
        Controls.Add(Vista);
    }

    protected async Task Preparar()
    {
        if (Programa.Entorno == null)
        {
            string perfil = Environment.GetEnvironmentVariable("MANANTIAL_PERFIL");
            if (string.IsNullOrEmpty(perfil))
                perfil = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ElManantial");
            Programa.Entorno = await CoreWebView2Environment.CreateAsync(null, perfil, null);
        }
        await Vista.EnsureCoreWebView2Async(Programa.Entorno);
        CoreWebView2 web = Vista.CoreWebView2;
        web.Settings.AreDevToolsEnabled = false;
        web.Settings.IsStatusBarEnabled = false;
        web.Settings.IsPasswordAutosaveEnabled = false;
        web.Settings.IsGeneralAutofillEnabled = false;
        web.NewWindowRequested += AlPedirVentana;
        web.WindowCloseRequested += delegate { Close(); };
        web.NavigationStarting += AlNavegar;
        web.ServerCertificateErrorDetected += AlDudarDelCertificado;
    }

    void AlDudarDelCertificado(object s, CoreWebView2ServerCertificateErrorDetectedEventArgs e)
    {
        bool sirve = EsDelSistema(e.RequestUri) && Programa.EsLaPrincipal(e.ServerCertificate.ToX509Certificate2());
        e.Action = sirve ? CoreWebView2ServerCertificateErrorAction.AlwaysAllow : CoreWebView2ServerCertificateErrorAction.Cancel;
    }

    static bool EsDelSistema(string destino)
    {
        return destino == Programa.Direccion || destino.StartsWith(Programa.Direccion + "/", StringComparison.OrdinalIgnoreCase);
    }

    // Lo que no es del sistema se abre en el navegador, nunca adentro de la ventana.
    static void AbrirAfuera(string destino)
    {
        if (destino.StartsWith("https://") || destino.StartsWith("http://"))
            Process.Start(new ProcessStartInfo(destino) { UseShellExecute = true });
    }

    void AlNavegar(object s, CoreWebView2NavigationStartingEventArgs e)
    {
        if (e.Uri.StartsWith("data:") || e.Uri.StartsWith("about:") || e.Uri.StartsWith("blob:") || EsDelSistema(e.Uri)) return;
        e.Cancel = true;
        AbrirAfuera(e.Uri);
    }

    // Los comprobantes para imprimir se abren en una ventana aparte del sistema.
    async void AlPedirVentana(object s, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        if (!EsDelSistema(e.Uri) && !e.Uri.StartsWith("about:")) { AbrirAfuera(e.Uri); return; }
        var espera = e.GetDeferral();
        try
        {
            var hija = new Impresion();
            hija.Show();
            e.NewWindow = await hija.Abrir();
        }
        finally { espera.Complete(); }
    }
}

class Impresion : Ventana
{
    public Impresion() { ClientSize = new Size(960, 860); }

    public async Task<CoreWebView2> Abrir()
    {
        await Preparar();
        Vista.CoreWebView2.DocumentTitleChanged += delegate { Text = Vista.CoreWebView2.DocumentTitle; };
        return Vista.CoreWebView2;
    }
}

class Principal : Ventana
{
    readonly NotifyIcon bandeja = new NotifyIcon();
    Process servidor;
    bool apagando;
    bool aviseBandeja;

    public Principal()
    {
        ClientSize = new Size(1280, 800);
        MinimumSize = new Size(420, 500);
        WindowState = FormWindowState.Maximized;
        Load += async delegate { await Arrancar(); };
        FormClosing += AlCerrar;

        if (Programa.EsServidor)
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("Abrir El Manantial", null, delegate { Traer(); });
            menu.Items.Add("Apagar el sistema", null, delegate { Apagar(); });
            bandeja.Icon = Icon;
            bandeja.Text = Programa.Nombre;
            bandeja.ContextMenuStrip = menu;
            bandeja.DoubleClick += delegate { Traer(); };
            bandeja.Visible = true;
        }
    }

    public void Traer()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Maximized;
        Activate();
    }

    async Task Arrancar()
    {
        try { await Preparar(); }
        catch (Exception e)
        {
            MessageBox.Show("Falta WebView2, que normalmente ya viene con Windows 11.\n\nSe baja gratis de Microsoft: buscar \"WebView2 Runtime\".\n\n" + e.Message,
                Programa.Nombre, MessageBoxButtons.OK, MessageBoxIcon.Error);
            apagando = true;
            Close();
            return;
        }
        Vista.CoreWebView2.WebMessageReceived += async delegate { await Conectar(); };
        await Conectar();
    }

    async Task Conectar()
    {
        Mostrar("Abriendo el sistema…", "", false);
        if (!await Responde())
        {
            if (Programa.EsServidor)
            {
                string error = await Task.Run(new Func<string>(Encender));
                if (error != null) { Mostrar("No se pudo abrir el sistema", error, true); return; }
            }
            bool listo = false;
            for (int i = 0; i < 40 && !listo; i++)
            {
                await Task.Delay(300);
                listo = await Responde();
                if (!Programa.EsServidor && i >= 1) break;
            }
            if (!listo)
            {
                Mostrar("No se pudo conectar", Programa.EsServidor
                    ? "El sistema no respondió. El detalle está en _registro_arranque.txt, en la carpeta App."
                    : "Fijate que haya internet y que la PC principal esté prendida con el sistema abierto. Si cambió de lugar o de dirección, hay que prepararla de nuevo con node src/otra-pc.js.", true);
                return;
            }
        }
        Vista.CoreWebView2.Navigate(Programa.Direccion + "/");
    }

    void Mostrar(string titulo, string detalle, bool boton)
    {
        Vista.CoreWebView2.NavigateToString("<!doctype html><meta charset=utf-8><style>"
            + "body{font-family:'Segoe UI',sans-serif;color:#4a494a;display:grid;place-items:center;height:95vh;margin:0;text-align:center}"
            + "p{max-width:32em;line-height:1.5}button{background:#fd5a1d;color:#fff;border:0;border-radius:8px;padding:12px 28px;font-size:16px;cursor:pointer}"
            + "</style><div><h2>" + WebUtility.HtmlEncode(titulo) + "</h2><p>" + WebUtility.HtmlEncode(detalle) + "</p>"
            + (boton ? "<button onclick=\"chrome.webview.postMessage('reintentar')\">Reintentar</button>" : "") + "</div>");
    }

    static Task<bool> Responde()
    {
        return Task.Run(delegate
        {
            try
            {
                var pedido = (HttpWebRequest)WebRequest.Create(Programa.Direccion + "/api/sesion");
                pedido.Timeout = 5000;
                using (var r = (HttpWebResponse)pedido.GetResponse()) return r.StatusCode == HttpStatusCode.OK;
            }
            catch (WebException) { return false; }
        });
    }

    // ---------- Solo en la PC que tiene los datos ----------

    static readonly object candado = new object();

    static void Anotar(string linea)
    {
        lock (candado)
        {
            try { File.AppendAllText(Path.Combine(Programa.CarpetaApp, "_registro_arranque.txt"), linea + Environment.NewLine); }
            catch (IOException) { }
        }
    }

    static ProcessStartInfo Orden(string programa, string argumentos)
    {
        return new ProcessStartInfo(programa, argumentos)
        {
            WorkingDirectory = Programa.CarpetaApp,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8
        };
    }

    static Process Lanzar(string argumentos)
    {
        Process p = Process.Start(Orden("node", argumentos));
        p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (!string.IsNullOrEmpty(e.Data)) Anotar(e.Data); };
        p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (!string.IsNullOrEmpty(e.Data)) Anotar(e.Data); };
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        return p;
    }

    /// <summary>Copia de seguridad, servidor y tunel. Devuelve el problema, o null si salio bien.</summary>
    string Encender()
    {
        if (!File.Exists(Path.Combine(Programa.CarpetaApp, "src", "server.js")))
            return "Esta carpeta no tiene el sistema. Si esta PC se conecta a otra, falta el archivo direccion.txt al lado del programa.";
        Anotar("=================================================");
        Anotar("Arranque (ventana propia): " + DateTime.Now);
        try
        {
            using (Process copia = Lanzar("src/backup.js")) copia.WaitForExit(60000);
            servidor = Lanzar("src/server.js");
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return "Falta instalar Node.js. Se baja de nodejs.org (la versión LTS).";
        }
        if (File.Exists(Path.Combine(Programa.CarpetaApp, "datos", "tunel-token.txt")))
        {
            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/c TUNEL.bat")
                { WorkingDirectory = Programa.CarpetaApp, WindowStyle = ProcessWindowStyle.Minimized, UseShellExecute = true });
            }
            catch (System.ComponentModel.Win32Exception e) { Anotar("No abrió el túnel: " + e.Message); }
        }
        return null;
    }

    // En la PC principal, cerrar la ventana no corta a los otros locales: el
    // sistema sigue andando al lado del reloj hasta "Apagar el sistema".
    void AlCerrar(object s, FormClosingEventArgs e)
    {
        if (Programa.EsServidor && !apagando && e.CloseReason != CloseReason.WindowsShutDown)
        {
            e.Cancel = true;
            Hide();
            if (!aviseBandeja)
            {
                aviseBandeja = true;
                bandeja.ShowBalloonTip(5000, "El Manantial sigue andando",
                    "Los otros locales pueden seguir trabajando. Para apagarlo: clic derecho en este ícono.", ToolTipIcon.Info);
            }
            return;
        }
        bandeja.Visible = false;
        if (servidor != null && !servidor.HasExited) { try { servidor.Kill(); } catch (InvalidOperationException) { } }
    }

    void Apagar()
    {
        if (MessageBox.Show("Si lo apagás, los otros locales y los celulares no van a poder entrar.\n\n¿Apagar el sistema?",
            Programa.Nombre, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        apagando = true;
        Close();
    }
}
