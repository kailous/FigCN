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
        Application.ResourceAssembly = typeof(MainWindow).Assembly;
        var app = new App();
        app.InitializeComponent();
        var window = new MainWindow();
        var root = (FrameworkElement)window.Content;
        var output = Directory.CreateDirectory("windows-preview").FullName;
        void Capture(string name, int width, int height)
        {
            var size = new Size(width, height);
            root.Measure(size);
            if (height > 1000) height = (int)Math.Ceiling(root.DesiredSize.Height);
            root.Arrange(new Rect(0, 0, width, height));
            root.UpdateLayout();
            var bmp = new RenderTargetBitmap(width * 2, height * 2, 192, 192, PixelFormats.Pbgra32);
            bmp.Render(root);
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(bmp));
            using var file = File.Create(Path.Combine(output, name + ".png"));
            png.Save(file);
            Console.WriteLine($"{name} {width}x{height}");
        }
        void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        Capture("home", 338, 1400);
        var nav = (StackPanel)window.FindName("Nav");
        var names = new[] { "general", "enhance", "mcp", "logs", "about" };
        for (var i = 0; i < names.Length; i++)
        {
            Click((Button)nav.Children[i]);
            Capture(names[i], 760, 590);
        }
        app.Shutdown();
    }
}
