using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using FigCN;

class Preview
{
    [STAThread]
    static void Main()
    {
        using var prompt = typeof(MainWindow).Assembly.GetManifestResourceStream("FigCN.Doubao.md")
            ?? throw new InvalidDataException("Missing Doubao.md");
        using var reader = new StreamReader(prompt);
        var text = reader.ReadToEnd().Replace("{{port}}", "18456");
        if (!text.Contains("http://127.0.0.1:18456/mcp") || !text.Contains("figma_get_status"))
            throw new InvalidDataException("Invalid Doubao prompt");
        var app = new Application();
        var window = new MainWindow();
        var root = (FrameworkElement)window.Content;
        var output = Directory.CreateDirectory("windows-preview").FullName;
        RenderTargetBitmap home = null;
        void Capture(string name, int width, int height)
        {
            var size = new Size(width, height);
            root.Measure(size);
            if (height > 1000) height = (int)Math.Ceiling(root.DesiredSize.Height);
            root.Arrange(new Rect(0, 0, width, height));
            root.UpdateLayout();
            var bmp = new RenderTargetBitmap(width * 2, height * 2, 192, 192, PixelFormats.Pbgra32);
            bmp.Render(root);
            if (name == "home") home = bmp;
            if (name == "mcp")
            {
                var overview = new DrawingVisual();
                using (var dc = overview.RenderOpen())
                {
                    dc.DrawRectangle(new SolidColorBrush(Color.FromRgb(220, 226, 236)), null, new Rect(0, 0, 1170, 638));
                    void Panel(BitmapSource image, double left)
                    {
                        var rect = new Rect(left, (638 - image.Height) / 2, image.Width, image.Height);
                        dc.PushClip(new RectangleGeometry(rect, 10, 10));
                        dc.DrawImage(image, rect);
                        dc.Pop();
                    }
                    Panel(home, 24);
                    Panel(bmp, 386);
                }
                var combined = new RenderTargetBitmap(2340, 1276, 192, 192, PixelFormats.Pbgra32);
                combined.Render(overview);
                Save("overview", combined);
            }
            Save(name, bmp);
            Console.WriteLine($"{name} {width}x{height}");
        }
        void Save(string name, BitmapSource bmp)
        {
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(bmp));
            using var file = File.Create(Path.Combine(output, name + ".png"));
            png.Save(file);
        }
        void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Capture("home", 338, 1400);
        var nav = (StackPanel)window.FindName("Nav");
        var names = new[] { "general", "enhance", "mcp", "logs", "about" };
        for (var i = 0; i < names.Length; i++)
        {
            Click((Button)nav.Children[i]);
            Capture(names[i], 760, 590);
            if (names[i] == "mcp")
            {
                ((ScrollViewer)window.FindName("PageScroll")).ScrollToEnd();
                root.UpdateLayout();
                Capture("quick-setup", 760, 590);
                var presets = (ListBox)window.FindName("Preset");
                var snippet = (TextBox)window.FindName("Snippet");
                var copy = (Button)window.FindName("CopyMcpConfigButton");
                var promptBar = (DockPanel)window.FindName("PromptBar");
                if (presets.Items.Count != 5 || presets.SelectedIndex != 0)
                    throw new InvalidDataException("Unexpected MCP presets");
                var general = snippet.Text;
                presets.SelectedIndex = 4;
                if (snippet.Text.ReplaceLineEndings() != text.ReplaceLineEndings() || !copy.IsEnabled || (string)copy.Content != "复制提示词" ||
                    promptBar.Visibility != Visibility.Collapsed)
                    throw new InvalidDataException("Doubao preview does not match the bundled prompt");
                Capture("doubao", 760, 590);
                presets.SelectedIndex = 1;
                if (!snippet.Text.Contains("18456/mcp") || (string)copy.Content != "复制配置")
                    throw new InvalidDataException("Unexpected HTTP configuration");
                presets.SelectedIndex = 0;
                if (snippet.Text != general || promptBar.Visibility != Visibility.Visible)
                    throw new InvalidDataException("General prompt did not recover after switching");
            }
        }
        app.Shutdown();
    }
}
