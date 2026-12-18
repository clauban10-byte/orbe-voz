// Orbe flotante: ventana sin bordes, con fondo transparente (ventana "layered" con
// transparencia por píxel), siempre encima y arrastrable. Dibuja la misma esfera de
// partículas de la ventana del navegador y lee el estado que escribe el mod (estado.json).
// Escrito para el compilador de Windows PowerShell 5.1 (C# 5): sin sintaxis moderna.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

public class OrbeFlotante : Form
{
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref PUNTO pptDst, ref TAMANO psize, IntPtr hdcSrc, ref PUNTO pprSrc, int crKey, ref MEZCLA pblend, int dwFlags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hDC);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)] struct PUNTO { public int x, y; public PUNTO(int a, int b) { x = a; y = b; } }
    [StructLayout(LayoutKind.Sequential)] struct TAMANO { public int cx, cy; public TAMANO(int a, int b) { cx = a; cy = b; } }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct MEZCLA { public byte op, flags, alpha, format; }

    const int N = 750;
    readonly float[] ux = new float[N], uy = new float[N], uz = new float[N], lat = new float[N], fase = new float[N], tam = new float[N];
    readonly float[] px = new float[N], py = new float[N], pz = new float[N];
    readonly int[] orden = new int[N];
    readonly string dir;
    readonly System.Windows.Forms.Timer reloj = new System.Windows.Forms.Timer();
    int lado = 320;
    double t, rotY, rotX, energia = 0.1, impulso;
    double[] colP = { 0, 240, 255 }, colS = { 138, 43, 226 };
    string estado = "reposo", estadoPrevio = "reposo";
    DateTime errorDesde = DateTime.MinValue;
    double glitch; // 1 al empezar un error y baja a 0 en 300 ms
    readonly Random azarGlitch = new Random();
    long ultimaLectura, inicioAudio;
    string wavActual = "";
    float[] envolvente;
    DateTime ultimoCuadro = DateTime.Now;

    public static void Correr(string carpeta)
    {
        bool nuevo;
        using (var unico = new Mutex(true, "Local\\OrbeVozFlotante", out nuevo))
        {
            if (!nuevo) return;
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.Run(new OrbeFlotante(carpeta));
        }
    }

    public OrbeFlotante(string carpeta)
    {
        dir = carpeta;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        LeerPreferencias();
        Size = new Size(lado, lado);
        double aureo = (1 + Math.Sqrt(5)) / 2;
        var azar = new Random(7);
        for (int i = 0; i < N; i++)
        {
            double th = 2 * Math.PI * i / aureo, ph = Math.Acos(1 - 2 * (i + 0.5) / N);
            ux[i] = (float)(Math.Sin(ph) * Math.Cos(th)); uy[i] = (float)(Math.Sin(ph) * Math.Sin(th)); uz[i] = (float)Math.Cos(ph);
            lat[i] = (float)ph; fase[i] = (float)(azar.NextDouble() * Math.PI * 2); tam[i] = (float)(azar.NextDouble() * 1.4 + 0.9);
        }
        var menu = new ContextMenuStrip();
        menu.Items.Add("Pequeño", null, delegate { CambiarTamano(220); });
        menu.Items.Add("Mediano", null, delegate { CambiarTamano(320); });
        menu.Items.Add("Grande", null, delegate { CambiarTamano(440); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Cerrar orbe", null, delegate { Close(); });
        ContextMenuStrip = menu;
        MouseDown += delegate (object s, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) { ReleaseCapture(); SendMessage(Handle, 0xA1, 2, 0); impulso = 0.05; GuardarPreferencias(); }
        };
        reloj.Interval = 15;
        reloj.Tick += delegate { Cuadro(); };
        reloj.Start();
    }

    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.ExStyle |= 0x80000 | 0x80 | 0x8; return cp; } // layered, toolwindow, topmost
    }

    void CambiarTamano(int nuevo) { lado = nuevo; Size = new Size(lado, lado); GuardarPreferencias(); }

    string ArchivoPreferencias { get { return Path.Combine(dir, "flotante.txt"); } }

    void LeerPreferencias()
    {
        var zona = Screen.PrimaryScreen.WorkingArea;
        int x = zona.Right - lado - 24, y = zona.Bottom - lado - 24;
        try
        {
            var partes = File.ReadAllText(ArchivoPreferencias).Split(',');
            x = int.Parse(partes[0]); y = int.Parse(partes[1]); lado = int.Parse(partes[2]);
            if (!SystemInformation.VirtualScreen.IntersectsWith(new Rectangle(x, y, lado, lado))) { x = zona.Right - lado - 24; y = zona.Bottom - lado - 24; }
        }
        catch { }
        Location = new Point(x, y);
    }

    void GuardarPreferencias()
    {
        try { File.WriteAllText(ArchivoPreferencias, Location.X + "," + Location.Y + "," + lado); } catch { }
    }

    static long AhoraMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

    void LeerEstado()
    {
        long ahora = AhoraMs();
        if (ahora - ultimaLectura < 150) return;
        ultimaLectura = ahora;
        string json;
        try { json = File.ReadAllText(Path.Combine(dir, "estado.json")); } catch { return; }
        var m = Regex.Match(json, "\"estado\"\\s*:\\s*\"(\\w+)\"");
        if (m.Success) estado = m.Groups[1].Value;
        if (estado == "apagado") { Close(); return; }
        var w = Regex.Match(json, "\"wav\"\\s*:\\s*\"([\\w.-]+)\"");
        var ini = Regex.Match(json, "\"inicio\"\\s*:\\s*(\\d+)");
        if (w.Success && ini.Success && (w.Groups[1].Value + ini.Groups[1].Value) != wavActual)
        {
            wavActual = w.Groups[1].Value + ini.Groups[1].Value;
            inicioAudio = long.Parse(ini.Groups[1].Value);
            envolvente = Envolvente(Path.Combine(dir, w.Groups[1].Value));
        }
        if (estado != "hablando") envolvente = null;
    }

    // Volumen de la voz cada 1/60 s, leído del WAV de Piper (PCM de 16 bits).
    static float[] Envolvente(string ruta)
    {
        try
        {
            byte[] b = File.ReadAllBytes(ruta);
            int tasa = BitConverter.ToInt32(b, 24), canales = BitConverter.ToInt16(b, 22), p = 12, datos = -1, largo = 0;
            while (p + 8 <= b.Length)
            {
                string id = System.Text.Encoding.ASCII.GetString(b, p, 4); int tamano = BitConverter.ToInt32(b, p + 4);
                if (id == "data") { datos = p + 8; largo = Math.Min(tamano, b.Length - datos); break; }
                p += 8 + tamano;
            }
            if (datos < 0) return null;
            int muestras = largo / (2 * canales), paso = Math.Max(1, tasa / 60);
            var env = new float[muestras / paso + 1];
            float max = 0.0001f;
            for (int k = 0; k < env.Length; k++)
            {
                double s = 0; int n = 0;
                for (int j = k * paso; j < Math.Min(muestras, (k + 1) * paso); j++) { double v = BitConverter.ToInt16(b, datos + j * 2 * canales) / 32768.0; s += v * v; n++; }
                env[k] = (float)Math.Sqrt(s / Math.Max(1, n)); if (env[k] > max) max = env[k];
            }
            for (int k = 0; k < env.Length; k++) env[k] /= max;
            return env;
        }
        catch { return null; }
    }

    void Paleta(out double[] p, out double[] s, out double giro)
    {
        switch (estado)
        {
            case "pensando": p = new double[] { 214, 150, 255 }; s = new double[] { 90, 200, 255 }; giro = 0.022; break;
            case "hablando": p = new double[] { 0, 255, 136 }; s = new double[] { 0, 153, 255 }; giro = 0.008; break;
            case "error": p = new double[] { 255, 59, 74 }; s = new double[] { 122, 0, 16 }; giro = 0.012; break;
            case "listo": p = new double[] { 255, 225, 120 }; s = new double[] { 0, 240, 255 }; giro = 0.012; break;
            default: p = new double[] { 0, 240, 255 }; s = new double[] { 138, 43, 226 }; giro = 0.004; break;
        }
    }

    static Color C(double[] c, int a, double f) { return Color.FromArgb(Math.Max(0, Math.Min(255, a)), (int)Math.Min(255, c[0] * f), (int)Math.Min(255, c[1] * f), (int)Math.Min(255, c[2] * f)); }

    // Latido de "listo": dos pulsos seguidos cada 1,2 s, como un corazón.
    static double Latido()
    {
        double f = (AhoraMs() % 1200) / 1200.0;
        double a = Math.Exp(-Math.Pow(f - 0.12, 2) / 0.0018), b = 0.7 * Math.Exp(-Math.Pow(f - 0.3, 2) / 0.0018);
        return 0.25 + 0.75 * Math.Max(a, b);
    }

    void Cuadro()
    {
        var ahora = DateTime.Now;
        double dt = Math.Min(3, (ahora - ultimoCuadro).TotalMilliseconds / (1000.0 / 60)); // en cuadros de 60 fps
        ultimoCuadro = ahora;
        t += dt;
        LeerEstado();
        if (IsDisposed) return;
        // Error: efecto glitch breve (300 ms) al entrar en ese estado.
        if (estado != estadoPrevio) { if (estado == "error") errorDesde = DateTime.Now; estadoPrevio = estado; }
        glitch = estado == "error" ? Math.Max(0, 1 - (DateTime.Now - errorDesde).TotalMilliseconds / 300.0) : 0;
        double[] objP, objS; double giro;
        Paleta(out objP, out objS, out giro);
        double kc = 1 - Math.Exp(-dt / 60 / 0.32);
        for (int i = 0; i < 3; i++) { colP[i] += (objP[i] - colP[i]) * kc; colS[i] += (objS[i] - colS[i]) * kc; }
        double voz = -1;
        if (envolvente != null) { long k = (AhoraMs() - inicioAudio) / (1000 / 60); if (k >= 0 && k < envolvente.Length) voz = envolvente[k]; }
        double objetivo = estado == "hablando" ? (voz >= 0 ? 0.15 + 0.85 * voz : 0.5 + 0.5 * Math.Abs(Math.Sin(t * 0.21) * Math.Sin(t * 0.07 + 1)))
            : estado == "listo" ? Latido() : estado == "pensando" ? 0.35 : estado == "error" ? 0.7 : 0.1;
        energia += (objetivo - energia) * (1 - Math.Exp(-dt / 60 / (estado == "listo" ? 0.03 : 0.08)));
        rotY += (giro + impulso) * dt; rotX += (giro * 0.35 + impulso * 0.5) * dt; impulso *= Math.Pow(0.94, dt);
        Dibujar();
    }

    void Dibujar()
    {
        int L = lado;
        using (var bmp = new Bitmap(L, L, PixelFormat.Format32bppArgb))
        {
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                float cx = L / 2f, cy = L / 2f, R = (float)(L * 0.3);
                // Resplandor del núcleo.
                using (var camino = new GraphicsPath())
                {
                    float rg = (float)(R * (1.35 + energia * 0.35));
                    camino.AddEllipse(cx - rg, cy - rg, rg * 2, rg * 2);
                    using (var pincel = new PathGradientBrush(camino))
                    {
                        pincel.CenterColor = C(colP, (int)(70 + energia * 90), 1);
                        pincel.SurroundColors = new[] { Color.FromArgb(0, 0, 0, 0) };
                        g.FillPath(pincel, camino);
                    }
                }
                // Anillos orbitales.
                for (int a = 0; a < 3; a++)
                {
                    float rr = (float)(R * (1.2 + a * 0.1 + energia * 0.08));
                    double ini = t * (estado == "pensando" ? 0.06 : 0.012) * (a % 2 == 1 ? -1 : 1) + a * 2.1;
                    double largo = estado == "pensando" ? Math.PI * 0.7 : Math.PI * (0.25 + energia * 0.9);
                    var estadoG = g.Save();
                    g.TranslateTransform(cx, cy); g.RotateTransform(a * 28f);
                    using (var lapiz = new Pen(C(a == 1 ? colS : colP, (int)(110 + energia * 130), 1.1), (float)(2 + energia * 2)))
                    {
                        lapiz.StartCap = LineCap.Round; lapiz.EndCap = LineCap.Round;
                        g.DrawArc(lapiz, -rr, -rr * (0.92f - a * 0.04f), rr * 2, rr * 2 * (0.92f - a * 0.04f), (float)(ini * 180 / Math.PI), (float)(largo * 180 / Math.PI));
                    }
                    g.Restore(estadoG);
                }
                // Partículas, de atrás hacia adelante.
                double cY = Math.Cos(rotY), sY = Math.Sin(rotY), cX = Math.Cos(rotX), sX = Math.Sin(rotX);
                for (int i = 0; i < N; i++)
                {
                    double onda = Math.Sin(lat[i] * 6 - t * 0.18) * (estado == "hablando" ? 0.06 : 0.015);
                    double ruido = Math.Sin(t * 0.05 + fase[i]) * 0.01;
                    double r = R * (1 + energia * 0.12 + onda + ruido);
                    double bx = ux[i] * r, by = uy[i] * r, bz = uz[i] * r;
                    double x1 = bx * cY - bz * sY, z1 = bz * cY + bx * sY;
                    double y2 = by * cX - z1 * sX, z2 = z1 * cX + by * sX;
                    double esc = 420 / (420 + z2 + R);
                    px[i] = (float)(cx + x1 * esc); py[i] = (float)(cy + y2 * esc);
                    if (glitch > 0 && i % 4 == 0) { px[i] += (float)((azarGlitch.NextDouble() - 0.5) * 0.12 * L * glitch); py[i] += (float)((azarGlitch.NextDouble() - 0.5) * 0.06 * L * glitch); } pz[i] = (float)z2; orden[i] = i;
                }
                Array.Sort((float[])pz.Clone(), orden);
                Array.Reverse(orden);
                foreach (int i in orden)
                {
                    double alfa = Math.Max(0.3, Math.Min(1, (R - pz[i]) / (R * 1.5)));
                    float rad = (float)(tam[i] * (420 / (420 + pz[i] + R)) * (1 + energia * 0.5) * (L / 320.0));
                    using (var pincel = new SolidBrush(C(i % 4 == 0 ? colS : colP, (int)(alfa * 255), 1)))
                        g.FillEllipse(pincel, px[i] - rad, py[i] - rad, rad * 2, rad * 2);
                }
                // Etiqueta del estado.
                string texto = estado == "error" ? "ERROR" : estado == "pensando" ? "PENSANDO" : estado == "hablando" ? "HABLANDO" : estado == "listo" ? "LISTO" : "EN REPOSO";
                using (var fuente = new Font("Segoe UI Semibold", Math.Max(8f, L / 32f)))
                {
                    var medida = g.MeasureString(texto, fuente);
                    float w = medida.Width + 16, h = medida.Height + 4, x = cx - w / 2, y = L - h - 6;
                    using (var fondo = new SolidBrush(Color.FromArgb(170, 9, 10, 15))) g.FillRectangle(fondo, x, y, w, h);
                    using (var borde = new Pen(C(colP, 200, 1), 1.5f)) g.DrawRectangle(borde, x, y, w, h);
                    using (var letra = new SolidBrush(Color.White)) g.DrawString(texto, fuente, letra, x + 8, y + 2);
                }
            }
            Pintar(bmp);
        }
    }

    // Copia el cuadro a la ventana con su transparencia por píxel.
    void Pintar(Bitmap bmp)
    {
        IntPtr pantalla = GetDC(IntPtr.Zero), memoria = CreateCompatibleDC(pantalla), hBmp = IntPtr.Zero, viejo = IntPtr.Zero;
        try
        {
            hBmp = bmp.GetHbitmap(Color.FromArgb(0));
            viejo = SelectObject(memoria, hBmp);
            var tam = new TAMANO(bmp.Width, bmp.Height); var origen = new PUNTO(0, 0); var destino = new PUNTO(Left, Top);
            var mezcla = new MEZCLA { op = 0, flags = 0, alpha = 255, format = 1 };
            UpdateLayeredWindow(Handle, pantalla, ref destino, ref tam, memoria, ref origen, 0, ref mezcla, 2);
        }
        finally
        {
            ReleaseDC(IntPtr.Zero, pantalla);
            if (hBmp != IntPtr.Zero) { SelectObject(memoria, viejo); DeleteObject(hBmp); }
            DeleteDC(memoria);
        }
    }
}
