%% Resample a noisy signal on a finer grid
t  = linspace(0, 2*pi, 40);
y  = sin(t) + 0.1 * randn(size(t));
tq = linspace(0, 2*pi, 400);
yq = interp1(t, y, tq, "spline");

%% Compare
err = max(abs(yq - sin(tq)));
printf("max deviation %.3f\n", err);
