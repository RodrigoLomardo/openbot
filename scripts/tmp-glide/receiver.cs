using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
public class Receiver : Form {
  static string log;
  static void Say(string line) { File.AppendAllText(log, line + "\n"); }
  [STAThread] public static void Main(string[] args) { log = args[0]; Application.EnableVisualStyles(); Application.Run(new Receiver()); }
  public Receiver() {
    Text = "Glide receiver"; StartPosition = FormStartPosition.Manual; Location = new Point(60, 40); Size = new Size(760, 560);
    var button = new Button { Text = "Add circle", Bounds = new Rectangle(30, 30, 160, 40) };
    button.Click += (s, e) => Say("click");
    var field = new TextBox { Bounds = new Rectangle(30, 100, 300, 30) };
    field.TextChanged += (s, e) => Say("text " + field.Text);
    field.KeyDown += (s, e) => Say("key " + e.KeyData);
    field.GotFocus += (s, e) => Say("focus field");
    var pad = new Panel { Bounds = new Rectangle(360, 30, 340, 220), BackColor = Color.LightSteelBlue };
    pad.MouseDown += (s, e) => { Say("down " + e.Button + " " + e.X + " " + e.Y + " " + Control.ModifierKeys); };
    pad.MouseMove += (s, e) => { if (e.Button == MouseButtons.Left) Say("move " + e.X + " " + e.Y); };
    pad.MouseUp += (s, e) => Say("up " + e.Button + " " + e.X + " " + e.Y);
    pad.MouseDoubleClick += (s, e) => Say("double " + e.X + " " + e.Y);
    var list = new ListBox { Bounds = new Rectangle(30, 270, 300, 220) };
    for (var i = 0; i < 200; i++) list.Items.Add("Row " + i);
    var timer = new Timer { Interval = 50 }; var top = 0;
    timer.Tick += (s, e) => { if (list.TopIndex != top) { top = list.TopIndex; Say("scroll " + top); } };
    timer.Start();
    Controls.AddRange(new Control[] { button, field, pad, list });
    Resize += (s, e) => Say("size " + Bounds.X + " " + Bounds.Y + " " + Bounds.Width + " " + Bounds.Height);
    Shown += (s, e) => { var o = PointToScreen(Point.Empty); Say("ready " + o.X + " " + o.Y); };
  }
}
