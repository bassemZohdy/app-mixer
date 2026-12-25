// An app that shows the web page whose address is its launch argument -url. WebKit treats the page's data as on a device with a disk of 400 MB, of which
// all sites of the app together may use a tenth, so that a check reaches the limit where WebKit evicts.
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// The settings with which WebKit tests its own limits. They are not public, which does not matter for an app that only runs in a simulator.
@interface _WKWebsiteDataStoreConfiguration : NSObject
@property (nonatomic, copy) NSNumber *volumeCapacityOverride;
@property (nonatomic, copy) NSNumber *originQuotaRatio;
@property (nonatomic, copy) NSNumber *totalQuotaRatio;
@end

@interface WKWebsiteDataStore (Host)
- (instancetype)_initWithConfiguration:(_WKWebsiteDataStoreConfiguration *)configuration;
@end

@interface Host : UIResponder <UIApplicationDelegate, UIWindowSceneDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation Host

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options
{
    _WKWebsiteDataStoreConfiguration *storage = [NSClassFromString(@"_WKWebsiteDataStoreConfiguration") new];
    storage.volumeCapacityOverride = @(400 * 1024 * 1024);
    storage.originQuotaRatio = @0.5;
    storage.totalQuotaRatio = @0.1;

    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = [[WKWebsiteDataStore alloc] _initWithConfiguration:storage];
    WKWebView *view = [[WKWebView alloc] initWithFrame:CGRectZero configuration:configuration];
    [view loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[NSUserDefaults.standardUserDefaults stringForKey:@"url"]]]];

    UIViewController *controller = [UIViewController new];
    controller.view = view;
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.rootViewController = controller;
    [self.window makeKeyAndVisible];
}

@end

int main(int argc, char *argv[])
{
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(Host.class));
    }
}
